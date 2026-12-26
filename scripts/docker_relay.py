#!/usr/bin/env python3
"""The user's own relay as they would run it: the image and
deploy/relay/compose.yaml with Caddy, on synthetic vaults.

Example: python3 scripts/docker_relay.py target/debug

Needs a running Docker daemon with Compose, the image built as
`frostflake-relay` (docker build -f Dockerfile.relay -t frostflake-relay .),
and `pkm-mesh` and `pkm-mesh-net` in the given directory.

It checks that the relay runs as a non-root user with a private /data, that
the link is printed only by the `link` command and never logged, not even by
Caddy for a browser's request that fails, that two
devices which know only each other's keys sync through Caddy and the relay,
that a wrong token does not get through, that a new token locks the old
link out, and that `docker compose stop` is prompt. Then
deploy/relay/beside-sync-server.yaml: a Caddy already running on another
Compose project's network reaches the relay with the site from its header.

The name is `localhost`, so Caddy signs the certificate itself; a public
name with a certificate from Let's Encrypt is not checked here.
"""

import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

DEPLOY = Path(__file__).resolve().parent.parent / "deploy/relay"
COMPOSE = DEPLOY / "compose.yaml"
PROJECT = "frostflake-relay-check"


def run(*command, check=True):
    result = subprocess.run([str(part) for part in command], capture_output=True, text=True,
                            timeout=120)
    if check and result.returncode != 0:
        raise AssertionError(f"{' '.join(map(str, command[:4]))}: {result.stderr}")
    return result


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def eventually(check, what, seconds=40):
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        time.sleep(0.2)


def pair(bin_dir, root):
    """Two devices of one group, brought together over the loopback."""
    mesh = bin_dir / "pkm-mesh"
    for name in ("a", "b"):
        (root / name).mkdir()
    run(mesh, "create", "--state", root / "a.state", "--name", "Desk", "--kit-file", root / "kit")
    address = f"127.0.0.1:{free_port()}"
    host = subprocess.Popen(
        [mesh, "pair", "--state", root / "a.state", "--vault", root / "a", "--listen", address,
         "--allow-write", "--yes"], stdout=subprocess.PIPE, text=True)
    code = None
    for line in host.stdout:
        found = re.fullmatch(r"pairing code: (\S+)", line.strip())
        if found:
            code = found.group(1)
            break
    assert code, "pair printed no code"
    # The code goes in on standard input, so that it is in no process list.
    joined = subprocess.run(
        [mesh, "join", "--state", root / "b.state", "--vault", root / "b", "--peer", address,
         "--name", "Laptop", "--allow-write", "--yes"], input=f"{code}\n", text=True,
        capture_output=True, timeout=60)
    assert joined.returncode == 0, joined.stderr
    host.communicate(timeout=60)


class Device:
    def __init__(self, bin_dir, root, name, link, ca):
        self.log = open(root / f"{name}.log", "ab")
        env = dict(os.environ, NO_PROXY="localhost,127.0.0.1", no_proxy="localhost,127.0.0.1")
        for proxy in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY"):
            env.pop(proxy, None)
        self.process = subprocess.Popen(
            [bin_dir / "pkm-mesh-net", "run", "--state", root / f"{name}.state", "--vault",
             root / name, "--bind", "127.0.0.1:0", "--interval", "1", "--relay-link", link,
             "--relay-ca", ca, "--allow-write"], stdout=self.log, stderr=self.log, env=env)

    def stop(self):
        self.process.terminate()
        self.process.wait(timeout=20)
        self.log.close()


def main(bin_dir, root):
    https, http = free_port(), free_port()
    text = COMPOSE.read_text()
    # What the app's wizard fills in, and ports that are free here.
    name = f"localhost:{https}"
    text = text.replace('"serve", "relay.example.com"', f'"serve", "{name}"')
    text = text.replace("https://relay.example.com", "https://localhost")
    text = text.replace('"443:443"', f'"127.0.0.1:{https}:443"')
    text = text.replace('"80:80"', f'"127.0.0.1:{http}:80"')
    file = root / "compose.yaml"
    file.write_text(text)

    def compose(*args, check=True):
        return run("docker", "compose", "-f", file, "-p", PROJECT, *args, check=check)

    devices = []
    try:
        compose("up", "-d", "--no-build")
        relay = lambda *args: compose("exec", "-T", "relay", "pkm-relay", "/data", *args).stdout
        user, mode = compose("exec", "-T", "relay", "sh", "-c",
                             "id -u; stat -c %a /data/token").stdout.split()
        assert (user, mode) == ("10001", "600"), (user, mode)
        link = relay("link").strip()
        assert re.fullmatch(rf"https://{name}/#token=[0-9a-f]{{64}}", link), "not a link"
        token = link.split("token=")[1]

        ca = root / "ca.pem"
        eventually(lambda: compose("cp", "caddy:/data/caddy/pki/authorities/local/root.crt", ca,
                                   check=False).returncode == 0, "Caddy's certificate")
        pair(bin_dir, root)

        def start(link_text):
            path = root / "link"
            path.touch(mode=0o600)
            path.write_text(link_text)
            devices[:] = [Device(bin_dir, root, name, path, ca) for name in ("a", "b")]

        def stop():
            while devices:
                devices.pop().stop()

        note = lambda name, file: (root / name / file)
        same = lambda file: note("b", file).exists() and \
            note("b", file).read_bytes() == note("a", file).read_bytes()

        start(link)
        note("a", "Plan.md").write_bytes("# Plan\r\n\r\nThrough the relay – ⚙\r\n".encode())
        started = time.monotonic()
        eventually(lambda: same("Plan.md"), "the note through the relay")
        first = time.monotonic() - started
        stop()

        # The old link stops working once there is a new token.
        relay("new-token")
        started = time.monotonic()
        compose("stop", "relay")
        stopped = time.monotonic() - started
        assert stopped < 8, f"stopping the relay took {stopped:.1f} s"
        # Caddy logs a request that fails, with its headers; a browser has the
        # token in one of them.
        header = root / "header"
        header.touch(mode=0o600)
        header.write_text(f"Sec-WebSocket-Protocol: iroh-relay-v2, frostflake-token.{token}\n")
        run("curl", "-sk", "--noproxy", "*", "-o", "/dev/null", "-H", f"@{header}",
            f"https://localhost:{https}/relay")
        assert '"status":502' in compose("logs", "caddy").stdout, "Caddy did not log the failure"
        compose("start", "relay")
        # `start` returns before the relay is up, and a relay that ended at
        # once must say why; one that Docker had to restart counts as failed.
        up = lambda: compose("exec", "-T", "relay", "true", check=False).returncode == 0
        try:
            eventually(up, "the relay after its restart", 20)
            container = compose("ps", "-a", "-q", "relay").stdout.strip()
            restarts = run("docker", "inspect", "-f", "{{.RestartCount}}", container).stdout.strip()
            assert restarts == "0", f"the relay ended and was restarted {restarts} times"
        except AssertionError as error:
            said = compose("ps", "-a", check=False).stdout + \
                compose("logs", "--tail", "40", "relay", check=False).stdout
            raise AssertionError(f"{error}\n{re.sub('[0-9a-f]{64}', '(hidden)', said)}") from error
        fresh = relay("link").strip()
        assert fresh != link
        start(link)
        note("a", "Later.md").write_text("with the old link\n")
        time.sleep(8)
        assert not note("b", "Later.md").exists(), "the old token still works"
        stop()
        start(fresh)
        eventually(lambda: same("Later.md"), "the note with the new link")
        stop()

        logs = compose("logs").stdout + (root / "a.log").read_text(errors="replace")
        for secret in (token, fresh.split("token=")[1]):
            assert secret not in logs, "a token was logged"
        print(f"relay: synced through Caddy in {first:.1f} s, old link refused, "
              f"stopped in {stopped:.1f} s")
    finally:
        for device in devices:
            device.stop()
        compose("down", "-v", check=False)


def beside(root):
    """The relay on the network of a Caddy that was there before it."""
    network, caddy, https = f"{PROJECT}-net", f"{PROJECT}-caddy", free_port()
    text = (DEPLOY / "beside-sync-server.yaml").read_text()
    site = "".join(line[4:] for line in text.splitlines(keepends=True)
                   if line.startswith("#   ") and "docker" not in line)
    assert "reverse_proxy relay:3340" in site, site
    (root / "Caddyfile").write_text(site.replace("relay.example.com", "localhost"))
    file = root / "beside.yaml"
    file.write_text(text.replace("pkm-sync_internal", network))
    compose = ["docker", "compose", "-f", file, "-p", PROJECT]
    try:
        run("docker", "network", "create", network)
        run("docker", "run", "-d", "--name", caddy, "--network", network,
            "-p", f"127.0.0.1:{https}:443", "-v", f"{root / 'Caddyfile'}:/etc/caddy/Caddyfile:ro",
            "caddy:2")
        run(*compose, "up", "-d", "--no-build")
        answer = lambda: run("curl", "-sk", "--noproxy", "*", "-o", "/dev/null", "-w",
                             "%{http_code}", f"https://localhost:{https}/ping", check=False).stdout
        eventually(lambda: answer() == "200", "the relay behind the other Caddy")
    finally:
        run(*compose, "down", "-v", check=False)
        run("docker", "rm", "-f", "-v", caddy, check=False)
        run("docker", "network", "rm", network, check=False)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    with tempfile.TemporaryDirectory(prefix="pkm-relay-") as folder:
        main(Path(sys.argv[1]).resolve(), Path(folder))
        beside(Path(folder))
    print("relay: also reached beside a Caddy that was there before")
