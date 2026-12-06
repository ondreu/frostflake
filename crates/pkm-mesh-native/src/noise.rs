//! The LAN transport (Iris's advice, December 6): one TCP connection,
//! encrypted with Noise, carrying the session's messages in order. Noise
//! uses fresh keys on both sides (pattern NN); the session then proves
//! each device key by signing the Noise handshake hash, so a relay that
//! terminates two handshakes and forwards between them is refused. The
//! internet path moves the same messages onto one iroh stream later.
//!
//! Framing: a session message is a u64 length and its bytes, split into
//! Noise transport messages of at most 65,535 bytes, each sent with a u16
//! length.

use std::{
    io::{self, Read, Write},
    net::TcpStream,
    time::Duration,
};

use pkm_mesh::session::Conn;

const PATTERN: &str = "Noise_NN_25519_ChaChaPoly_BLAKE2s";
const MAX_NOISE: usize = 65_535;
const TAG: usize = 16;
/// The largest session message accepted (a cap against a peer announcing
/// an absurd length).
const MAX_MESSAGE: u64 = 1 << 32;

pub struct NoiseConn {
    stream: TcpStream,
    transport: snow::TransportState,
    binding: [u8; 32],
}

fn other(error: snow::Error) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

fn send_frame(stream: &mut TcpStream, bytes: &[u8]) -> io::Result<()> {
    let length = u16::try_from(bytes.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
    let mut frame = length.to_be_bytes().to_vec();
    frame.extend(bytes);
    stream.write_all(&frame)
}

fn recv_frame(stream: &mut TcpStream) -> io::Result<Vec<u8>> {
    let mut length = [0u8; 2];
    stream.read_exact(&mut length)?;
    let mut frame = vec![0u8; u16::from_be_bytes(length) as usize];
    stream.read_exact(&mut frame)?;
    Ok(frame)
}

impl NoiseConn {
    /// Runs the Noise handshake on a connected stream. `initiator` is the
    /// side that opened the connection.
    pub fn handshake(mut stream: TcpStream, initiator: bool) -> io::Result<Self> {
        stream.set_nodelay(true)?;
        // A peer that stops answering does not hold the device forever.
        stream.set_read_timeout(Some(Duration::from_secs(60)))?;
        let builder = snow::Builder::new(PATTERN.parse().map_err(other)?);
        let mut state = if initiator {
            builder.build_initiator()
        } else {
            builder.build_responder()
        }
        .map_err(other)?;
        let mut buffer = vec![0u8; MAX_NOISE];
        // NN: initiator -> e, responder -> e, ee.
        if initiator {
            let length = state.write_message(&[], &mut buffer).map_err(other)?;
            send_frame(&mut stream, &buffer[..length])?;
            let frame = recv_frame(&mut stream)?;
            state.read_message(&frame, &mut buffer).map_err(other)?;
        } else {
            let frame = recv_frame(&mut stream)?;
            state.read_message(&frame, &mut buffer).map_err(other)?;
            let length = state.write_message(&[], &mut buffer).map_err(other)?;
            send_frame(&mut stream, &buffer[..length])?;
        }
        let binding: [u8; 32] = state
            .get_handshake_hash()
            .try_into()
            .map_err(|_| io::Error::other("unexpected handshake hash length"))?;
        let transport = state.into_transport_mode().map_err(other)?;
        Ok(Self {
            stream,
            transport,
            binding,
        })
    }

    fn send_chunk(&mut self, plain: &[u8]) -> io::Result<()> {
        let mut sealed = vec![0u8; plain.len() + TAG];
        let length = self
            .transport
            .write_message(plain, &mut sealed)
            .map_err(other)?;
        send_frame(&mut self.stream, &sealed[..length])
    }

    fn recv_chunk(&mut self) -> io::Result<Vec<u8>> {
        let sealed = recv_frame(&mut self.stream)?;
        let mut plain = vec![0u8; sealed.len()];
        let length = self
            .transport
            .read_message(&sealed, &mut plain)
            .map_err(other)?;
        plain.truncate(length);
        Ok(plain)
    }
}

impl Conn for NoiseConn {
    fn send(&mut self, message: &[u8]) -> io::Result<()> {
        let mut framed = (message.len() as u64).to_be_bytes().to_vec();
        framed.extend(message);
        for chunk in framed.chunks(MAX_NOISE - TAG) {
            self.send_chunk(chunk)?;
        }
        Ok(())
    }

    fn recv(&mut self) -> io::Result<Vec<u8>> {
        let mut data = self.recv_chunk()?;
        let header: [u8; 8] = data
            .get(..8)
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or(io::ErrorKind::InvalidData)?;
        let length = u64::from_be_bytes(header);
        if length > MAX_MESSAGE {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let total = 8 + length as usize;
        while data.len() < total {
            data.extend(self.recv_chunk()?);
        }
        if data.len() != total {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(data.split_off(8))
    }

    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}
