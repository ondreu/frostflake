#!/usr/bin/env python3
"""Exercise pkm-sync-server over HTTP.

Example: python3 scripts/smoke_sync_server.py target/debug/pkm-sync-server

Creates a private state directory, a vault, and devices, starts the server
on a free local port, and checks authentication, Host handling, blobs,
compare-and-swap pushes, replay, groups, paging, the long poll, SSE, and a
restart. The server never decrypts anything, so the blobs and metadata here
are random bytes; the Rust tests cover real sealed versions.
"""

import base64
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import uuid

MAX_BLOB = 4 << 20


def hex_id():
    return uuid.uuid4().hex


def admin(binary, state, *args):
    result = subprocess.run([binary, state, *args], capture_output=True, text=True,
                            timeout=60, check=True)
    return result.stdout


def parse_lines(text):
    return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)


def run(client, *args):
    return subprocess.run([client, *args], capture_output=True, text=True,
                          timeout=120, check=True).stdout


def claim_and_pair(binary, client, state, root, names):
    """Claims the first device and pairs the rest; returns (vault, tokens)."""
    server = Server(binary, state)
    try:
        url = f"http://127.0.0.1:{server.port}"
        code = admin(binary, state, "setup-code").strip()
        infos = {}
        first_state = os.path.join(root, f"{names[0]}.sync")
        infos[names[0]] = parse_lines(run(client, "claim", "--state", first_state,
                                          "--server", url, "--code", code, "--name", names[0]))
        vault = infos[names[0]]["vault_id"]
        for name in names[1:]:
            host = subprocess.Popen(
                [client, "add-session", "--state", first_state, "--server", url,
                 "--vault-id", vault, "--token-file", os.path.join(first_state, "token"),
                 "--key-file", os.path.join(first_state, "key"),
                 "--device-id", infos[names[0]]["device_id"]],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            offer = {}
            for line in host.stdout:
                if "=" in line:
                    k, v = line.strip().split("=", 1)
                    offer[k] = v
                if "join_url" in offer and "code" in offer:
                    break
            infos[name] = parse_lines(run(client, "join", offer["join_url"], offer["code"], name,
                                          "--state", os.path.join(root, f"{name}.sync")))
            host.wait(timeout=60)
        tokens = {name: info["token"] for name, info in infos.items()}
        return server, vault, tokens
    except Exception:
        server.stop()
        raise


class Server:
    def __init__(self, binary, state, *options):
        self.process = subprocess.Popen([binary, state, "serve", "127.0.0.1:0", *options],
                                        stderr=subprocess.PIPE, text=True)
        line = self.process.stderr.readline()
        self.port = int(re.search(r":(\d+)$", line.strip()).group(1))

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=30)


class Client:
    def __init__(self, port, vault, token, host=None):
        self.port, self.vault, self.token = port, vault, token
        self.host = host or f"127.0.0.1:{port}"

    def request(self, method, path, body=None, raw=False, timeout=30, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=timeout)
        headers = {"Host": self.host, **(headers or {})}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        if body is not None and not raw:
            body = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        connection.request(method, f"/v1/vaults/{self.vault}{path}", body=body,
                           headers=headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        if raw or response.getheader("Content-Type", "").startswith("application/octet"):
            return response.status, data, response
        return response.status, json.loads(data) if data else None, response

    def put_blob(self, data):
        blob = hashlib.sha256(data).hexdigest()
        status, _, _ = self.request(
            "PUT", f"/blobs/{blob}?epoch={'0' * 32}", data, raw=True)
        assert status == 204, status
        return blob

    def push(self, *versions):
        status, result, _ = self.request(
            "POST", "/versions", {"versions": list(versions)})
        assert status == 200, (status, result)
        return result


def version(file_id, parent, blobs, group=None, mode="chunks"):
    content = {"mode": mode, "blobs": blobs} if mode == "chunks" else {"mode": mode}
    body = {"version_id": hex_id(), "file_id": file_id, "parent": parent,
            "content": content, "metadata": base64.b64encode(os.urandom(64)).decode()}
    if group:
        body["group"] = group
    return body


def main(binary):
    client = os.path.join(os.path.dirname(binary), "pkm-sync-client")
    with tempfile.TemporaryDirectory(prefix="pkm-sync-smoke-") as root:
        state = os.path.join(root, "state")
        os.mkdir(state, 0o700)
        server, vault, tokens = claim_and_pair(binary, client, state, root, ["X13", "NAS"])
        token, second = tokens["X13"], tokens["NAS"]
        # A second, unrelated vault (its own server) for the cross-vault
        # refusal below.
        other_state = os.path.join(root, "other-state")
        os.mkdir(other_state, 0o700)
        other_server, other_vault, other_tokens = claim_and_pair(
            binary, client, other_state, os.path.join(root, "other"), ["Other"])
        other_token = other_tokens["Other"]
        try:
            client = Client(server.port, vault, token)
            peer = Client(server.port, vault, second)

            # Authentication and Host: the same 404 for every refusal.
            status, body, response = client.request("GET", "/heads")
            assert status == 200 and body == {"sequence": 0, "heads": []}, body
            assert response.getheader("X-Accel-Buffering") == "no"
            for refused in (Client(server.port, vault, None), Client(server.port, vault, "0" * 64),
                            Client(server.port, vault, other_token),
                            Client(server.port, hex_id(), token),
                            Client(server.port, "not-a-vault", token)):
                status, body, _ = refused.request("GET", "/heads")
                assert (status, body) == (404, {"error": "not_found"}), (status, body)
            status, body, _ = Client(server.port, vault, token, "evil.example").request("GET", "/heads")
            assert (status, body) == (421, {"error": "unknown_host"}), (status, body)

            # Blobs: verified by hash, idempotent, size-limited.
            data = os.urandom(5000)
            status, body, _ = client.request("PUT", f"/blobs/{'0' * 64}", data, raw=True)
            assert status == 400, status
            blob = client.put_blob(data)
            assert client.put_blob(data) == blob
            status, stored, _ = peer.request("GET", f"/blobs/{blob}", raw=True)
            assert status == 200 and stored == data
            big = os.urandom(MAX_BLOB + 1)
            status, _, _ = client.request("PUT", f"/blobs/{hashlib.sha256(big).hexdigest()}", big,
                                          raw=True)
            assert status == 413, status

            # Pushes: missing blobs, accepted, replayed, conflict.
            file_id = hex_id()
            pending = os.urandom(100)
            first = version(file_id, None, [blob, hashlib.sha256(pending).hexdigest()])
            result = client.push(first)
            assert result == {"status": "missing_blobs",
                              "blobs": [hashlib.sha256(pending).hexdigest()]}, result
            client.put_blob(pending)
            assert client.push(first) == {"status": "accepted", "seqs": [1]}
            assert client.push(first) == {"status": "accepted", "seqs": [1]}
            ours = version(file_id, first["version_id"], [blob])
            theirs = version(file_id, first["version_id"], [blob])
            assert peer.push(theirs) == {"status": "accepted", "seqs": [2]}
            result = client.push(ours)
            assert result["status"] == "conflict", result
            assert result["heads"][0]["version"]["version_id"] == theirs["version_id"]
            status, body, _ = client.request(
                "POST", "/versions", {"versions": []})
            assert body["status"] == "invalid", body
            status, body, _ = client.request(
                "POST", "/blobs/missing",
                {"blobs": [{"blob": blob}, {"blob": "1" * 64}]})
            assert body == {
                "missing": [["1" * 64, "0" * 32]]
            }, body

            # A group lands whole, and pages do not split it.
            group = hex_id()
            files = [hex_id() for _ in range(3)]
            members = [version(f, None, [blob], group) for f in files]
            assert client.push(*members) == {"status": "accepted", "seqs": [3, 4, 5]}
            status, page, _ = client.request("GET", "/changes?after=2&limit=1")
            assert [v["seq"] for v in page["versions"]] == [3, 4, 5], page
            assert page["sequence"] == 5 and page["more"] is False, page
            status, page, _ = client.request("GET", "/changes?after=0&limit=1")
            assert [v["seq"] for v in page["versions"]] == [1] and page["more"], page

            # A client whose history the server no longer has is told so:
            # another version at `after`, or `after` past the sequence.
            at = first["version_id"]
            status, page, _ = client.request("GET", f"/changes?after=1&at={at}&limit=1")
            assert [v["seq"] for v in page["versions"]] == [2] and "rewound" not in page, page
            status, page, _ = client.request("GET", f"/changes?after=1&at={hex_id()}")
            assert page["rewound"] is True and page["versions"] == [], page
            status, page, _ = client.request("GET", "/changes?after=99&wait=5")
            assert page["rewound"] is True and page["sequence"] == 5, page
            # The checkpoint may be newer than `after`: a device's own push.
            status, page, _ = client.request("GET", f"/changes?after=0&at_seq=1&at={at}&limit=1")
            assert [v["seq"] for v in page["versions"]] == [1] and "rewound" not in page, page
            status, page, _ = client.request("GET", f"/changes?after=0&at_seq=9&at={at}")
            assert page["rewound"] is True, page
            status, body, _ = client.request("GET", "/changes?after=1&at=nothex")
            assert status == 400 and body["error"] == "invalid_version", (status, body)

            # Long poll: returns as soon as another device pushes.
            def later():
                time.sleep(0.5)
                peer.push(version(hex_id(), None, [blob]))
            threading.Thread(target=later).start()
            started = time.monotonic()
            status, page, _ = client.request("GET", "/changes?after=5&wait=10")
            elapsed = time.monotonic() - started
            assert [v["seq"] for v in page["versions"]] == [6] and elapsed < 3, (page, elapsed)
            started = time.monotonic()
            status, page, _ = client.request("GET", "/changes?after=6&wait=1")
            assert page["versions"] == [] and 0.9 < time.monotonic() - started < 3

            # SSE: the current sequence, then each new one.
            connection = http.client.HTTPConnection("127.0.0.1", server.port, timeout=10)
            connection.request("GET", f"/v1/vaults/{vault}/events",
                               headers={"Host": client.host,
                                        "Authorization": f"Bearer {token}"})
            response = connection.getresponse()
            assert response.status == 200
            assert response.getheader("Content-Type").startswith("text/event-stream")

            def event():
                fields = {}
                while True:
                    line = response.readline().decode().rstrip("\r\n")
                    if not line:
                        if fields:
                            return fields
                        continue
                    if line.startswith(":"):
                        continue
                    key, _, value = line.partition(":")
                    fields[key] = value.strip()

            first_event = event()
            assert first_event == {"event": "seq", "id": "6", "data": "6"}, first_event
            started = time.monotonic()
            peer.push(version(hex_id(), None, [blob]))
            assert event() == {"event": "seq", "id": "7", "data": "7"}
            assert time.monotonic() - started < 2

            # SIGTERM (docker stop) ends open long polls and SSE streams at
            # once instead of waiting for them.
            polled = {}
            def poll():
                try:
                    polled["status"] = client.request("GET", "/changes?after=7&wait=25")[0]
                except Exception as error:  # a closed connection is fine too
                    polled["status"] = repr(error)
            poller = threading.Thread(target=poll)
            poller.start()
            time.sleep(0.5)
            started = time.monotonic()
            server.process.terminate()
            server.process.wait(timeout=10)
            stopped = time.monotonic() - started
            poller.join(timeout=10)
            assert stopped < 3 and "status" in polled, (stopped, polled)
            connection.close()
        finally:
            server.stop()
            other_server.stop()

        # Restart: everything is still there. This time a web app origin
        # may call the API from a browser (CORS); other origins may not.
        app = "https://app.example.test"
        server = Server(binary, state, "--allowed-origin", app + "/")
        try:
            client = Client(server.port, vault, token)
            status, heads, response = client.request("GET", "/heads")
            assert heads["sequence"] == 7 and len(heads["heads"]) == 6, heads
            assert response.getheader("Access-Control-Allow-Origin") is None
            status, stored, _ = client.request("GET", f"/blobs/{blob}", raw=True)
            assert stored == data

            preflight = {"Origin": app, "Access-Control-Request-Method": "PUT",
                         "Access-Control-Request-Headers": "authorization,content-type"}
            status, body, response = Client(server.port, vault, None).request(
                "OPTIONS", f"/blobs/{blob}", headers=preflight)
            assert status == 204, (status, body)
            assert response.getheader("Access-Control-Allow-Origin") == app
            assert "PUT" in response.getheader("Access-Control-Allow-Methods")
            assert "authorization" in response.getheader("Access-Control-Allow-Headers")
            status, heads, response = client.request("GET", "/heads", headers={"Origin": app})
            assert status == 200 and heads["sequence"] == 7, (status, heads)
            assert response.getheader("Access-Control-Allow-Origin") == app
            assert response.getheader("Vary") == "origin"
            # Without a token an allowed origin gets nothing more than anyone.
            status, body, response = Client(server.port, vault, None).request(
                "GET", "/heads", headers={"Origin": app})
            assert (status, body) == (404, {"error": "not_found"}), (status, body)
            for other in ("https://evil.example", "http://app.example.test", "null"):
                for method, headers in (("GET", {"Origin": other}),
                                        ("OPTIONS", {**preflight, "Origin": other})):
                    status, body, response = client.request(method, "/heads", headers=headers)
                    assert (status, body) == (403, {"error": "unknown_origin"}), (other, status, body)
                    assert response.getheader("Access-Control-Allow-Origin") is None
        finally:
            server.stop()
    print("Sync server smoke passed: auth, Host, blobs, push, replay, conflict, groups, "
          "paging, rewound history, long poll, SSE, prompt shutdown, restart, CORS origins")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
