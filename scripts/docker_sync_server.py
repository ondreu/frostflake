#!/usr/bin/env python3
"""The self-hosting setup: the sync server image and the Compose file with
Caddy, on synthetic vaults.

Example: python3 scripts/docker_sync_server.py target/debug

Needs a running Docker daemon with Compose, the image built as
`rust-pkm-sync-server` (docker build -f Dockerfile.sync-server -t
rust-pkm-sync-server .), and `pkm-sync-client` in the given directory.

It checks the image alone: it runs as a non-root user with a private /data,
admin commands run through `docker exec`, tokens printed there do not reach
`docker logs`, PKM_SYNC_ALLOWED_HOSTS admits its host and refuses others, two
clients sync through it byte for byte, `docker stop` with an open long poll
is prompt, and the data survives a restart. Then the Compose file: with
SYNC_HOST=localhost and SYNC_TLS=internal, Caddy serves HTTPS with its own
CA, a client with that CA as --ca-file syncs and a client without it is
refused, an edit arrives through Caddy's long poll, and the backup and
restore commands from docs/self-hosting.md work: a private archive with the
database and blobs, and a restore after which the devices send back what the
server lost.
"""

import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

IMAGE = "rust-pkm-sync-server"
COMPOSE = Path(__file__).resolve().parent.parent / "deploy/sync-server/compose.yaml"
NOTE = "Daily/2026-12-06.md"
TEXT = "﻿# Daily\r\n\r\nCheck the pump.\r\n".encode()


def docker(*args, check=True, env=None):
    result = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=300,
                            env=env)
    if check and result.returncode != 0:
        raise AssertionError(f"docker {' '.join(args)}: {result.stderr}")
    return result


def request(port, path, host):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=40)
    connection.request("GET", path, headers={"Host": host})
    response = connection.getresponse()
    response.read()
    return response.status


class Devices:
    """Two client devices of one vault, syncing on the host."""

    def __init__(self, client, root, url, vault_id, infos, key, ca=None):
        self.commands = {}
        for name, info in infos.items():
            state_dir = root / f"{name}.sync"
            source = root.parent / f"{name}.sync" if (root.parent / f"{name}.sync").exists() else None
            if source and source != state_dir and not (state_dir / "token").exists():
                state_dir.mkdir(parents=True, exist_ok=True)
                for filename in ("token", "key", "signing.key", "trust.json", "wrapping.key"):
                    candidate = source / filename
                    if candidate.exists():
                        target = state_dir / filename
                        target.write_bytes(candidate.read_bytes())
                        target.chmod(0o600)
            vault = root / name
            vault.mkdir(exist_ok=True)
            command = [client, str(vault), "--state", str(state_dir),
                       "--server", url, "--vault-id", vault_id, "--token-file",
                       str(state_dir / "token"), "--key-file", str(key), "--device", name,
                       "--device-id", info["device_id"]]
            if ca:
                command += ["--ca-file", str(ca)]
            self.commands[name] = (vault, command)

    def vault(self, name):
        return self.commands[name][0]

    def sync(self, name, expect_ok=True, extra=()):
        result = subprocess.run([*self.commands[name][1], *extra], capture_output=True,
                                text=True, timeout=120, env=no_proxy())
        if expect_ok:
            assert result.returncode == 0, (name, result.stdout, result.stderr)
            return json.loads(result.stdout.strip().splitlines()[-1])
        return result


def no_proxy():
    env = dict(os.environ)
    env["NO_PROXY"] = env["no_proxy"] = "localhost,127.0.0.1"
    return env


def admin(container, *args):
    return docker("exec", container, "pkm-sync-server", "/data", *args).stdout


def parse_lines(text):
    return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)


def run_client(client, *args, env=None):
    return subprocess.run([client, *args], capture_output=True, text=True,
                          timeout=120, check=True, env=env).stdout


def setup_vault(container, root, client, url, ca=None):
    code = admin(container, "setup-code").strip()
    ca_args = ["--ca-file", str(ca)] if ca else []
    laptop_state = root / "Laptop.sync"
    claimed = parse_lines(run_client(client, "claim", "--state", str(laptop_state),
                                     "--server", url, "--code", code, "--name", "Laptop",
                                     *ca_args, env=no_proxy()))
    vault_id = claimed["vault_id"]
    key = laptop_state / "key"
    host = subprocess.Popen(
        [client, "add-session", "--state", str(laptop_state), "--server", url,
         "--vault-id", vault_id, "--token-file", str(laptop_state / "token"),
         "--key-file", str(key), "--device-id", claimed["device_id"], *ca_args],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=no_proxy())
    offer = {}
    for line in host.stdout:
        if "=" in line:
            k, v = line.strip().split("=", 1)
            offer[k] = v
        if "join_url" in offer and "code" in offer:
            break
    joined = parse_lines(run_client(client, "join", offer["join_url"], offer["code"], "Phone",
                                    "--state", str(root / "Phone.sync"), *ca_args,
                                    env=no_proxy()))
    host.wait(timeout=60)
    return vault_id, {"Laptop": claimed, "Phone": joined}, key


def image_checks(client, root):
    container = "pkm-sync-check"
    volume = "pkm-sync-check-data"
    docker("rm", "-f", container, check=False)
    docker("volume", "rm", "-f", volume, check=False)
    try:
        docker("run", "-d", "--name", container, "-p", "127.0.0.1::8080",
               "-e", "PKM_SYNC_ALLOWED_HOSTS=sync.example.internal",
               "-v", f"{volume}:/data", IMAGE)
        port = int(docker("port", container, "8080").stdout.strip().rsplit(":", 1)[1])
        time.sleep(0.5)
        user, mode = docker("exec", container, "sh", "-c",
                            "id -u; stat -c %a /data").stdout.split()
        assert user == "10001" and mode == "700", (user, mode)

        vault_id, infos, key = setup_vault(container, root, client, f"http://127.0.0.1:{port}")
        assert request(port, f"/v1/vaults/{vault_id}/heads", "sync.example.internal") == 404  # no token: as if absent
        assert request(port, f"/v1/vaults/{vault_id}/heads", "evil.example") == 421

        devices = Devices(client, root, f"http://127.0.0.1:{port}", vault_id, infos, key)
        laptop, phone = devices.vault("Laptop"), devices.vault("Phone")
        (laptop / "Daily").mkdir()
        (laptop / NOTE).write_bytes(TEXT)
        assert devices.sync("Laptop")["pushed"] == 1
        assert devices.sync("Phone")["pulled"] == 1
        assert (phone / NOTE).read_bytes() == TEXT

        # docker stop is prompt even with a long poll open.
        token = infos["Phone"]["token"]
        def poll():
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=40)
            try:
                connection.request("GET", f"/v1/vaults/{vault_id}/changes?after=1&wait=25",
                                   headers={"Authorization": f"Bearer {token}"})
                connection.getresponse().read()
            except OSError:
                pass
        poller = threading.Thread(target=poll)
        poller.start()
        time.sleep(0.5)
        started = time.monotonic()
        docker("stop", container)
        stopped = time.monotonic() - started
        poller.join(timeout=30)
        assert stopped < 5, stopped
        logs = docker("logs", container).stdout + docker("logs", container).stderr
        assert all(info["token"] not in logs for info in infos.values())

        # The data survives a restart.
        docker("start", container)
        port = int(docker("port", container, "8080").stdout.strip().rsplit(":", 1)[1])
        time.sleep(0.5)
        devices = Devices(client, root, f"http://127.0.0.1:{port}", vault_id, infos, key)
        (phone / NOTE).write_bytes(TEXT.replace(b"pump", b"valve"))
        assert devices.sync("Phone")["pushed"] == 1
        assert devices.sync("Laptop")["pulled"] == 1
        assert (laptop / NOTE).read_bytes() == TEXT.replace(b"pump", b"valve")
        return stopped
    finally:
        docker("rm", "-f", container, check=False)
        docker("volume", "rm", "-f", volume, check=False)


def compose_checks(client, root):
    project = "pkm-sync-compose-check"
    # An IP address as the host: clients send no SNI, which Caddy must
    # accept. Ports through the variables the guide documents.
    env = dict(os.environ, SYNC_HOST=os.environ.get("CHECK_SYNC_HOST", "127.0.0.1"),
               SYNC_TLS="internal", SYNC_HTTPS_PORT=str(free_port()),
               SYNC_HTTP_PORT=str(free_port()))
    compose = ["compose", "-f", str(COMPOSE), "-p", project]
    try:
        docker(*compose, "up", "-d", "--no-build", env=env)
        port = int(docker(*compose, "port", "caddy", "443", env=env)
                   .stdout.strip().rsplit(":", 1)[1])
        container = docker(*compose, "ps", "-q", "sync", env=env).stdout.strip()
        caddy = docker(*compose, "ps", "-q", "caddy", env=env).stdout.strip()
        ca = root / "caddy-root.pem"
        # Caddy creates its CA on the first TLS handshake or at start.
        deadline = time.monotonic() + 30
        while True:
            copied = docker("cp", f"{caddy}:/data/caddy/pki/authorities/local/root.crt",
                            str(ca), check=False)
            if copied.returncode == 0:
                break
            assert time.monotonic() < deadline, copied.stderr
            time.sleep(0.5)
        url = f"https://{env['SYNC_HOST']}:{port}"
        vault_id, infos, key = setup_vault(container, root, client, url, ca=ca)
        devices = Devices(client, root, url, vault_id, infos, key, ca=ca)
        laptop, phone = devices.vault("Laptop"), devices.vault("Phone")
        (laptop / "Daily").mkdir(exist_ok=True)
        (laptop / NOTE).write_bytes(TEXT)
        assert devices.sync("Laptop")["pushed"] == 1
        assert devices.sync("Phone")["pulled"] == 1
        assert (phone / NOTE).read_bytes() == TEXT

        untrusting = Devices(client, root / "untrusting", url, vault_id, infos, key)
        refused = untrusting.sync("Phone", expect_ok=False)
        assert refused.returncode != 0 and "certificate" in refused.stdout.lower(), refused

        # An edit arrives through Caddy's long poll.
        watcher = subprocess.Popen([*devices.commands["Phone"][1], "--watch", "0.2"],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   env=no_proxy())
        try:
            time.sleep(1)
            (laptop / NOTE).write_bytes(TEXT.replace(b"pump", b"seal"))
            started = time.monotonic()
            devices.sync("Laptop")
            deadline = started + 10
            while (phone / NOTE).read_bytes() != TEXT.replace(b"pump", b"seal"):
                assert time.monotonic() < deadline
                time.sleep(0.05)
            latency = time.monotonic() - started
        finally:
            watcher.terminate()
            watcher.wait(timeout=10)

        # The backup and restore commands from docs/self-hosting.md.
        archive = root / "sync-data.tar.gz"
        shell = lambda script: subprocess.run(
            ["sh", "-c", f"umask 077; {script}"], cwd=root, env=env, check=True,
            capture_output=True, timeout=300)
        dc = "docker compose -f " + str(COMPOSE) + " -p " + project
        shell(f"{dc} stop sync")
        shell(f"{dc} run --rm --no-deps -T --entrypoint tar sync -czf - -C /data . "
              f"> sync-data.tar.gz")
        assert archive.stat().st_mode & 0o077 == 0
        listing = subprocess.run(["tar", "-tzf", str(archive)], capture_output=True, text=True,
                                 check=True).stdout.split()
        assert "./sync.sqlite3" in listing and "./blobs/" in listing, listing
        shell(f"{dc} start sync")
        time.sleep(1)
        # A change after the backup, then a restore. With a signed history
        # checkpoint the restored server is a rollback, so the client must
        # refuse it with a typed code and keep its bytes; recovery from an
        # older backup is now an explicit user decision, not a silent rewind.
        latest = TEXT.replace(b"pump", b"gasket")
        (laptop / NOTE).write_bytes(latest)
        devices.sync("Laptop")
        shell(f"{dc} stop sync")
        shell(f"{dc} run --rm --no-deps -T --entrypoint sh sync "
              f"-c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < sync-data.tar.gz")
        shell(f"{dc} start sync")
        time.sleep(1)
        refused = devices.sync("Laptop", expect_ok=False)
        assert refused.returncode != 0
        assert "checkpoint_replay" in refused.stdout, (refused.stdout, refused.stderr)
        assert (laptop / NOTE).read_bytes() == latest
        # The same rollback is recoverable only by an explicit user decision:
        # the confirmed round writes nothing to the note and sends its newer
        # bytes back to the restored server.
        confirmed = devices.sync("Laptop", extra=("--confirm-restore", "true"))
        assert confirmed["pushed"] >= 1, confirmed
        assert (laptop / NOTE).read_bytes() == latest
        return latency
    finally:
        docker(*compose, "down", "-v", env=env, check=False)


def free_port():
    import socket
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def main(directory):
    client = str(Path(directory) / "pkm-sync-client")
    with tempfile.TemporaryDirectory(prefix="pkm-docker-sync-") as root:
        root = Path(root)
        (root / "image").mkdir()
        (root / "compose").mkdir()
        (root / "compose/untrusting").mkdir()
        stopped = image_checks(client, root / "image")
        latency = compose_checks(client, root / "compose")
    print(f"Docker sync server passed: non-root private /data, admin via exec, no tokens in "
          f"logs, allowed hosts, sync, stop in {stopped:.2f} s, restart; Compose with Caddy "
          f"internal TLS, CA trusted and required, edit through Caddy in {latency:.2f} s, backup and restore")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
