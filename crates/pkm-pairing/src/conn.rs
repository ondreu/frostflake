//! A connection that carries whole messages, in order.

/// A connection that carries whole messages, in order.
pub trait Conn {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()>;
    fn recv(&mut self) -> std::io::Result<Vec<u8>>;
    /// A value both ends of this connection share and nobody else can
    /// choose (for example the TLS or Noise handshake hash), so a proof
    /// made for one connection is useless on another.
    fn binding(&self) -> [u8; 32];
    /// Whether the connection currently runs through a relay (for the
    /// device map); transports without relays keep the default.
    fn through_relay(&self) -> bool {
        false
    }
}
