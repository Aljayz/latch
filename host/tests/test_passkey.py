import hashlib
import json
import os
import struct

import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from fido2 import cbor

import passkey

RP_ID = "aljayz.github.io"
ORIGIN = "android:apk-key-hash:test-value"
ORIGINS = [ORIGIN]


def b64u(data: bytes) -> str:
    return passkey.b64url_encode(data)


class Phone:
    """A stand-in authenticator: one P-256 key, one credential."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)

    def _cose(self) -> bytes:
        numbers = self.key.public_key().public_numbers()
        return cbor.encode(
            {
                1: 2,
                3: -7,
                -1: 1,
                -2: numbers.x.to_bytes(32, "big"),
                -3: numbers.y.to_bytes(32, "big"),
            }
        )

    def _client_data(self, kind: str, challenge: str, origin: str) -> bytes:
        return json.dumps(
            {"type": kind, "challenge": challenge, "origin": origin, "crossOrigin": False},
            separators=(",", ":"),
        ).encode()

    def register(self, options: dict, origin: str = ORIGIN, rp_id: str = RP_ID) -> dict:
        authenticator_data = (
            hashlib.sha256(rp_id.encode()).digest()
            + bytes([0x45])
            + struct.pack(">I", 0)
            + b"\x00" * 16
            + struct.pack(">H", len(self.credential_id))
            + self.credential_id
            + self._cose()
        )
        client_data = self._client_data("webauthn.create", options["challenge"], origin)
        return {
            "id": b64u(self.credential_id),
            "rawId": b64u(self.credential_id),
            "type": "public-key",
            "response": {
                "clientDataJSON": b64u(client_data),
                "attestationObject": b64u(
                    cbor.encode({"fmt": "none", "attStmt": {}, "authData": authenticator_data})
                ),
            },
        }

    def assert_(self, options: dict, count: int, origin: str = ORIGIN, rp_id: str = RP_ID) -> dict:
        authenticator_data = (
            hashlib.sha256(rp_id.encode()).digest()
            + bytes([0x05])
            + struct.pack(">I", count)
        )
        client_data = self._client_data("webauthn.get", options["challenge"], origin)
        signature = self.key.sign(
            authenticator_data + hashlib.sha256(client_data).digest(),
            ec.ECDSA(hashes.SHA256()),
        )
        return {
            "id": b64u(self.credential_id),
            "rawId": b64u(self.credential_id),
            "type": "public-key",
            "response": {
                "clientDataJSON": b64u(client_data),
                "authenticatorData": b64u(authenticator_data),
                "signature": b64u(signature),
                "userHandle": None,
            },
        }


@pytest.fixture()
def phone() -> Phone:
    return Phone()


@pytest.fixture()
def rp():
    return passkey.server(RP_ID, ORIGINS)


def enroll(rp, phone: Phone) -> dict:
    options, state = passkey.creation_options(rp, b"latch-user", "aljayz")
    return passkey.finish_registration(rp, state, phone.register(options))


def test_creation_options_are_webauthn_json(rp):
    options, _state = passkey.creation_options(rp, b"latch-user", "aljayz")

    assert isinstance(options["challenge"], str)
    assert options["rp"]["id"] == RP_ID
    assert options["user"]["name"] == "aljayz"
    assert options["pubKeyCredParams"][0]["alg"] == -7


def test_registration_returns_a_record(rp, phone):
    record = enroll(rp, phone)

    assert record["credentialId"] == b64u(phone.credential_id)
    assert record["signCount"] == 0
    assert passkey.credential_from_record(record).credential_id == phone.credential_id


def test_assertion_accepts_a_valid_signature(rp, phone):
    record = enroll(rp, phone)
    options, state = passkey.request_options(rp, [passkey.credential_from_record(record)])

    count = passkey.finish_assertion(
        rp, state, [passkey.credential_from_record(record)], phone.assert_(options, 1), 0
    )

    assert count == 1


def test_assertion_rejects_a_foreign_origin(rp, phone):
    record = enroll(rp, phone)
    credential = passkey.credential_from_record(record)
    options, state = passkey.request_options(rp, [credential])

    with pytest.raises(passkey.PasskeyError) as caught:
        passkey.finish_assertion(
            rp, state, [credential], phone.assert_(options, 1, origin="https://evil.example"), 0
        )

    assert caught.value.code == "origin"


def test_assertion_rejects_a_wrong_rp_id(rp, phone):
    record = enroll(rp, phone)
    credential = passkey.credential_from_record(record)
    options, state = passkey.request_options(rp, [credential])

    with pytest.raises(passkey.PasskeyError) as caught:
        passkey.finish_assertion(
            rp, state, [credential], phone.assert_(options, 1, rp_id="evil.example"), 0
        )

    assert caught.value.code in {"rp", "format"}


def test_assertion_rejects_a_lower_sign_count(rp, phone):
    record = enroll(rp, phone)
    credential = passkey.credential_from_record(record)
    options, state = passkey.request_options(rp, [credential])

    with pytest.raises(passkey.PasskeyError) as caught:
        passkey.finish_assertion(rp, state, [credential], phone.assert_(options, 3), 5)

    assert caught.value.code == "signcount"


def test_assertion_rejects_a_changed_challenge(rp, phone):
    record = enroll(rp, phone)
    credential = passkey.credential_from_record(record)
    options, state = passkey.request_options(rp, [credential])
    wrong = dict(options)
    wrong["challenge"] = b64u(os.urandom(32))

    with pytest.raises(passkey.PasskeyError) as caught:
        passkey.finish_assertion(rp, state, [credential], phone.assert_(wrong, 1), 0)

    assert caught.value.code == "challenge"
