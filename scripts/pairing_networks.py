#!/usr/bin/env python3
"""Pairing on real networks: a phone and a desk as processes in network
namespaces, with the networks that broke device sync before.

    scripts/pairing_networks.py [BIN_DIR] [NAME ...]

Everything happens in network and mount namespaces of its own, which vanish
with the script: the machine's own network, firewall and files stay as they
are. Without root it uses a user namespace; where those are not allowed
(Ubuntu's AppArmor), run it with sudo.

Needs iproute2, iptables, openssl and /dev/net/tun, and the binaries
`pkm-relay` and `examples/pair_probe` in BIN_DIR (default target/debug).

The phone is 192.168.50.20, the desk 192.168.50.30, and 10.99.0.1 is "the
internet" with a relay and a DNS server that, like some home routers, refuses
to look for IPv6 addresses.
"""

import asyncio
import concurrent.futures
import fcntl
import json
import os
import re
import select
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
LAN = "192.168.50.0/24"
RELAY = "10.99.0.1"


def run(*command):
    subprocess.run(command, check=True, stdout=subprocess.DEVNULL)


# --- small servers, run as processes of their own --------------------------

def tunnel(phone, internet):
    """A userspace VPN: tun0 on the device, tunx on the internet side."""
    def tun(namespace, name):
        fd = os.open(f"/run/netns/{namespace}", os.O_RDONLY)
        os.setns(fd, os.CLONE_NEWNET)
        os.close(fd)
        device = os.open("/dev/net/tun", os.O_RDWR)
        fcntl.ioctl(device, 0x400454CA, struct.pack("16sH", name.encode(), 0x1001))
        return device

    ends = [tun(phone, "tun0"), tun(internet, "tunx")]
    print("up", flush=True)
    while True:
        for ready in select.select(ends, [], [])[0]:
            try:
                os.write(ends[ready == ends[0]], os.read(ready, 65535))
            except OSError:
                pass


def dns():
    """Knows relay.test's IPv4 address and refuses every other question."""
    server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    server.bind((RELAY, 53))
    while True:
        query, client = server.recvfrom(512)
        end = query.index(b"\0", 12) + 1
        question, kind = query[12:end + 4], struct.unpack("!H", query[end:end + 2])[0]
        known = question.lower().startswith(b"\x05relay\x04test\0") and kind == 1
        flags = 0x8180 if known else 0x8185
        answer = query[:2] + struct.pack("!5H", flags, 1, int(known), 0, 0) + question
        if known:
            answer += struct.pack("!HHHIH", 0xC00C, 1, 1, 60, 4) + socket.inet_aton(RELAY)
        server.sendto(answer, client)


def https(certificate, key, port, to):
    """HTTPS in front of the relay, as Caddy is in deploy/relay."""
    async def pipe(reader, writer):
        try:
            while data := await reader.read(65536):
                writer.write(data)
                await writer.drain()
        except OSError:
            pass
        finally:
            writer.close()

    async def serve(reader, writer):
        try:
            inner = await asyncio.open_connection("127.0.0.1", int(to))
        except OSError:
            writer.close()
            return
        await asyncio.gather(pipe(reader, inner[1]), pipe(inner[0], writer))

    async def main():
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certificate, key)
        async with await asyncio.start_server(serve, "0.0.0.0", int(port), ssl=context) as server:
            await server.serve_forever()

    asyncio.run(main())


# --- one lab ---------------------------------------------------------------

class Lab:
    def __init__(self, name, bins, pki):
        self.name, self.bins, self.pki = name, bins, pki
        self.dir = tempfile.mkdtemp(prefix=f"pairing-{name}-")
        self.processes = []
        self.relay = None

    def ns(self, node):
        return f"{self.name}-{node}"

    def on(self, node, *command):
        run("ip", "netns", "exec", self.ns(node), *command)

    def start(self, node, *command, env=None, log=None):
        output = open(log or os.devnull, "wb")
        process = subprocess.Popen(
            ["ip", "netns", "exec", self.ns(node), *command],
            stdout=output, stderr=subprocess.STDOUT, env={**os.environ, **(env or {})})
        self.processes.append(process)
        return process

    def up(self, broadcasts=True):
        for node in ("phone", "desk", "router", "inet"):
            run("ip", "netns", "add", self.ns(node))
            self.on(node, "ip", "link", "set", "lo", "up")

        def cable(a, a_name, b, b_name):
            run("ip", "link", "add", a_name, "netns", self.ns(a), "type", "veth",
                "peer", "name", b_name, "netns", self.ns(b))

        def address(node, device, address):
            self.on(node, "ip", "addr", "add", address, "dev", device)
            self.on(node, "ip", "link", "set", device, "up")

        cable("router", "ri", "inet", "eth0")
        address("router", "ri", "10.99.0.254/24")
        address("inet", "eth0", f"{RELAY}/24")
        self.on("inet", "ip", "route", "add", "default", "via", "10.99.0.254")
        self.on("router", "sysctl", "-qw", "net.ipv4.ip_forward=1")
        self.on("router", "iptables", "-t", "nat", "-A", "POSTROUTING", "-o", "ri",
                "-j", "MASQUERADE")
        if broadcasts:
            cable("phone", "wlan0", "desk", "wlan0")
        for node, last in (("phone", 20), ("desk", 30)):
            if broadcasts:
                address(node, "wlan0", f"192.168.50.{last}/24")
                cable("router", f"r{node}", node, "up0")
                address("router", f"r{node}", f"172.31.{last}.0/31")
                address(node, "up0", f"172.31.{last}.1/31")
                self.on(node, "ip", "route", "add", "default", "via", f"172.31.{last}.0")
            else:
                # One network, but the router only passes what is meant for
                # one device.
                cable("router", f"r{node}", node, "wlan0")
                address(node, "wlan0", f"192.168.50.{last}/24")
                address("router", f"r{node}", "192.168.50.1/32")
                self.on("router", "ip", "route", "add", f"192.168.50.{last}/32", "dev", f"r{node}")
                conf = f"net.ipv4.conf.r{node}"
                self.on("router", "sysctl", "-qw", f"{conf}.proxy_arp=1",
                        f"{conf}.proxy_arp_pvlan=1", f"{conf}.send_redirects=0")
                self.on(node, "ip", "route", "add", "default", "via", "192.168.50.1")

    def isolate(self):
        """The two devices never reach each other (a guest network)."""
        for chain, way in (("OUTPUT", "-d"), ("INPUT", "-s")):
            self.on("phone", "iptables", "-A", chain, way, LAN, "-j", "DROP")

    def vpn(self, node):
        """wg-quick's full tunnel, with the kill switch of its manual."""
        log = f"{self.dir}/tun.log"
        with open(log, "wb") as output:
            self.processes.append(subprocess.Popen(
                [sys.executable, __file__, "--tunnel", self.ns(node), self.ns("inet")],
                stdout=output))
        wait(lambda: "up" in open(log).read(), 5, "the tunnel")
        self.on("inet", "ip", "addr", "add", "10.8.0.1/24", "dev", "tunx")
        self.on("inet", "ip", "link", "set", "tunx", "up")
        self.on(node, "ip", "addr", "add", "10.8.0.2/32", "dev", "tun0")
        self.on(node, "ip", "link", "set", "tun0", "up")
        self.on(node, "ip", "route", "add", "default", "dev", "tun0", "table", "51820")
        self.on(node, "ip", "rule", "add", "not", "fwmark", "51820", "table", "51820")
        self.on(node, "ip", "rule", "add", "table", "main", "suppress_prefixlength", "0")
        self.on(node, "iptables", "-I", "OUTPUT", "!", "-o", "tun0", "-m", "mark", "!",
                "--mark", "51820", "-m", "addrtype", "!", "--dst-type", "LOCAL", "-j", "REJECT")

    def with_relay(self):
        state = f"{self.dir}/relay"
        os.mkdir(state, 0o700)
        self.start("inet", sys.executable, __file__, "--dns")
        self.start("inet", f"{self.bins}/pkm-relay", state, "serve", "relay.test",
                   "127.0.0.1:3340", log=f"{self.dir}/relay.log")
        self.start("inet", sys.executable, __file__, "--https",
                   f"{self.pki}/relay.pem", f"{self.pki}/relay.key", "443", "3340")
        ready = ("import socket; address = socket.gethostbyname('relay.test')\n"
                 "for port in 443, 3340: "
                 "socket.create_connection((address if port == 443 else '127.0.0.1', port), 2)")
        wait(lambda: self.start("inet", sys.executable, "-c", ready).wait() == 0, 10, "the relay")
        self.relay = f"{self.dir}/link"
        with open(os.open(self.relay, os.O_WRONLY | os.O_CREAT, 0o600), "wb") as link:
            subprocess.run([f"{self.bins}/pkm-relay", state, "link"], stdout=link, check=True)

    def env(self, own):
        env = {"PKM_TEST_RELAY_CA": f"{self.pki}/ca.der"}
        if self.relay:
            env["PKM_TEST_COMMON_RELAY"] = self.relay
            if own:
                env["PKM_TEST_RELAY"] = self.relay
        return env

    def member(self, seconds=600, own_relay=True):
        """The desk shows a code; returns its process once it does."""
        os.makedirs(f"{self.dir}/desk")
        process = self.start("desk", f"{self.bins}/examples/pair_probe", "member",
                             f"{self.dir}/desk", str(seconds), env=self.env(own_relay),
                             log=f"{self.dir}/desk.log")
        wait(lambda: os.path.exists(f"{self.dir}/desk/code"), 20, "the code")
        return process

    def join(self, how, seconds=20, env=None):
        """The phone joins with the "code" or the "invite"; returns what its
        screen would say and how long that took."""
        home = f"{self.dir}/phone-{len(os.listdir(self.dir))}"
        log = f"{home}.log"
        started = time.monotonic()
        process = self.start("phone", f"{self.bins}/examples/pair_probe", "join", home,
                             how if how.startswith("/") else f"{self.dir}/desk/{how}",
                             str(seconds), env={**self.env(False), **(env or {})}, log=log)
        process.wait(120)
        lines = open(log).read().splitlines()
        self.home = home
        return Result(lines, time.monotonic() - started, home)

    def desk_log(self):
        return open(f"{self.dir}/desk.log").read()

    def down(self):
        for process in self.processes:
            process.poll() is None and process.kill()
        for process in self.processes:
            process.wait()
        for node in ("phone", "desk", "router", "inet"):
            subprocess.run(["ip", "netns", "del", self.ns(node)], stderr=subprocess.DEVNULL)
        shutil.rmtree(self.dir, ignore_errors=True)


class Result:
    def __init__(self, lines, seconds, home):
        self.lines, self.seconds, self.home = lines, seconds, home
        self.last = lines[-1] if lines else "nothing"

    def joined(self, way):
        assert self.last == "joined synced=true", self
        assert f"confirm {way}" in self.lines, self
        note = open(f"{self.home}/vault/Note.md").read()
        assert note == "from the desk\n", note
        return f"joined by {way.lower()} in {self.seconds:.1f} s"

    def failed(self, problem, within, **details):
        assert self.last.startswith("failed "), self
        told = json.loads(self.last[7:])
        assert told["problem"] == problem, self
        for key, value in details.items():
            assert told[key] == value, self
        assert self.seconds < within, self
        return f"{problem} after {self.seconds:.1f} s"

    def __str__(self):
        return f"{self.lines} after {self.seconds:.1f} s"


def wait(condition, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError(f"{what}: not within {seconds} s")


# --- the scenarios ----------------------------------------------------------

def home_network(lab):
    """Phone and desk on one ordinary network, no relay."""
    lab.up()
    lab.member()
    yield lab.join("code").joined("Network")


def home_network_scanned(lab):
    lab.up()
    lab.member()
    yield lab.join("invite").joined("Network")


def quiet_router(lab):
    """The router passes no broadcasts. A typed code still finds the desk,
    and the two meet again later."""
    lab.up(broadcasts=False)
    lab.member()
    yield lab.join("code").joined("Network")
    lab.start("phone", f"{lab.bins}/examples/pair_probe", "run", lab.home,
              log=f"{lab.dir}/run.log")
    wait(lambda: "running" in open(f"{lab.dir}/run.log").read(), 10, "the phone")
    with open(f"{lab.dir}/desk/vault/Later.md", "w") as note:
        note.write("later\n")
    started = time.monotonic()
    wait(lambda: os.path.exists(f"{lab.home}/vault/Later.md"), 30, "a later note")
    yield f"a later note in {time.monotonic() - started:.1f} s"


def quiet_router_scanned(lab):
    lab.up(broadcasts=False)
    lab.member()
    yield lab.join("invite").joined("Network")


def relay_only(lab):
    """The devices cannot reach each other at all."""
    lab.up()
    lab.isolate()
    lab.with_relay()
    lab.member()
    yield lab.join("invite").joined("Relay")


def relay_only_typed(lab):
    lab.up()
    lab.isolate()
    lab.with_relay()
    lab.member(own_relay=False)
    yield lab.join("code").joined("Relay")


def vpn_on_the_phone(lab):
    lab.up()
    lab.with_relay()
    lab.vpn("phone")
    lab.member()
    yield lab.join("invite").joined("Relay")


def vpn_on_the_desk(lab):
    lab.up()
    lab.with_relay()
    lab.vpn("desk")
    lab.member()
    yield lab.join("invite").joined("Relay")


def vpn_without_a_relay(lab):
    """No way through: the phone says so in time and names the VPN."""
    lab.up()
    lab.vpn("phone")
    lab.member()
    yield lab.join("invite", 8).failed("not_found", 11, vpn=True)


def desk_asleep(lab):
    lab.up()
    asleep(lab, lab.member())
    yield lab.join("invite", 8).failed("not_found", 11, vpn=False)


def desk_falls_asleep(lab):
    """While both screens ask. Before, this took a minute and ended with a
    system error."""
    lab.up()
    member = lab.member()

    def watch():
        wait(lambda: "Approve" in lab.desk_log(), 15, "the question")
        asleep(lab, member)

    watcher = threading.Thread(target=watch)
    watcher.start()
    result = lab.join("invite", 8, {"PKM_TEST_CONFIRM_AFTER": "2"})
    watcher.join()
    yield result.failed("left", 16)


def expired_code(lab):
    lab.up()
    lab.member(seconds=1)
    time.sleep(1.2)
    yield lab.join("code").failed("expired", 5)
    yield lab.join("invite").failed("expired", 5)


def wrong_code(lab):
    """The desk is found, but the secret part differs."""
    lab.up()
    lab.member()
    with open(f"{lab.dir}/desk/invite") as file:
        right = file.read()
    # Another window's code with this window's addresses.
    head, version, code, rest = right.split("/", 3)
    wrong = f"{lab.dir}/wrong"
    with open(os.open(wrong, os.O_WRONLY | os.O_CREAT, 0o600), "w") as file:
        file.write("/".join([head, version, other_code(code), rest]))
    yield lab.join(wrong).failed("wrong_code", 5)
    # One mistake does not use the window up.
    yield lab.join("code").joined("Network")


def other_code(code):
    """A well-formed code with another secret, for the same window; see
    pkm-pairing's `code.rs`."""
    letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    values = [letters.index(letter) for letter in code[:8]]
    values[4] ^= 1
    check = sum((2 * at + 1) * value for at, value in enumerate(values)) % 32
    return "".join(letters[value] for value in [*values, check])


def asleep(lab, process):
    """Stops the desk's program, as a suspended laptop."""
    pids = subprocess.run(["ip", "netns", "pids", lab.ns("desk")],
                          capture_output=True, text=True).stdout.split()
    for pid in pids:
        with open(f"/proc/{pid}/comm") as name:
            if name.read().strip() == "pair_probe":
                os.kill(int(pid), signal.SIGSTOP)


SCENARIOS = [
    home_network, home_network_scanned, quiet_router, quiet_router_scanned, relay_only,
    relay_only_typed, vpn_on_the_phone, vpn_on_the_desk, vpn_without_a_relay, desk_asleep,
    desk_falls_asleep, expired_code, wrong_code,
]


# --- running them -----------------------------------------------------------

def certificates(folder):
    def openssl(*args):
        subprocess.run(["openssl", *args], check=True, cwd=folder, capture_output=True)

    openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-days", "2", "-subj", "/CN=Test CA", "-keyout", "ca.key", "-out", "ca.pem")
    openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-subj", "/CN=relay.test", "-keyout", "relay.key", "-out", "relay.csr")
    with open(f"{folder}/ext", "w") as file:
        file.write("subjectAltName=DNS:relay.test\n")
    openssl("x509", "-req", "-in", "relay.csr", "-CA", "ca.pem", "-CAkey", "ca.key",
            "-CAcreateserial", "-days", "2", "-extfile", "ext", "-out", "relay.pem")
    openssl("x509", "-in", "ca.pem", "-outform", "DER", "-out", "ca.der")


def private_files():
    """/run for the namespaces' names, and this lab's DNS, seen by this
    script's processes only."""
    resolv = os.path.realpath("/etc/resolv.conf")
    run("mount", "--make-rprivate", "/")
    run("mount", "-t", "tmpfs", "tmpfs", "/run")
    os.makedirs("/run/netns")
    for path, text in ((resolv, f"nameserver {RELAY}\n"),
                       (os.path.realpath("/etc/hosts"), "127.0.0.1 localhost\n")):
        if path.startswith("/run/"):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as file:
                file.write(text)
            continue
        copy = f"/run/{os.path.basename(path)}"
        with open(copy, "w") as file:
            file.write(text)
        run("mount", "--bind", copy, path)


def main():
    args = sys.argv[1:]
    if args[:1] != ["--inside"]:
        alone = ["unshare", "--net", "--mount"]
        if os.geteuid() != 0:
            alone += ["--map-root-user", "--user"]
        os.execvp("unshare", [*alone, sys.executable, os.path.abspath(__file__), "--inside", *args])
    args = args[1:]
    bins = os.path.abspath(args[0] if args else os.path.join(HERE, "../target/debug"))
    chosen = [s for s in SCENARIOS if not args[1:] or s.__name__ in args[1:]]
    # The sandbox has no way to a proxy, and must not look for one.
    for name in [name for name in os.environ if name.lower().endswith("_proxy")]:
        del os.environ[name]
    private_files()
    failed = []
    with tempfile.TemporaryDirectory() as pki:
        certificates(pki)

        def one(numbered):
            number, scenario = numbered
            lab = Lab(f"l{number}", bins, pki)
            try:
                for told in scenario(lab):
                    print(f"{scenario.__name__}: {told}", flush=True)
            except Exception as error:  # report every scenario
                failed.append(scenario.__name__)
                desk = re.sub(r"[0-9a-f]{16,}", "KEY", lab.desk_log()) \
                    if os.path.exists(f"{lab.dir}/desk.log") else ""
                print(f"{scenario.__name__}: FAILED {error!r}\n{desk}", flush=True)
            finally:
                lab.down()

        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            list(pool.map(one, enumerate(chosen)))
    if failed:
        sys.exit(f"pairing networks: {len(failed)} failed: {', '.join(failed)}")
    print(f"pairing networks: {len(chosen)} scenarios passed")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--tunnel"]:
        tunnel(*sys.argv[2:])
    elif sys.argv[1:2] == ["--dns"]:
        dns()
    elif sys.argv[1:2] == ["--https"]:
        https(*sys.argv[2:])
    else:
        main()
