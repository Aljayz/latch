"""WebAuthn checks for the Latch login, on top of python-fido2.

The library verifies the type, the challenge, the origin, the RP ID hash, the
user flags and the ES256 signature. This module adds what it leaves to the
relying party: one use per challenge, and a sign count that never goes down.

`fido2` is vendored, because the daemon runs on the system Python with no
package installs. The folder sits next to this file, or under /usr/lib/latch.
"""

from __future__ import annotations

import base64
import sys
from pathlib import Path

for _extra in (Path("/usr/lib/latch/vendor"), Path(__file__).resolve().parent / "vendor"):
    if _extra.is_dir() and str(_extra) not in sys.path:
        sys.path.insert(0, str(_extra))

from fido2.server import Fido2Server, reject_cross_origin  # noqa: E402
from fido2.webauthn import (  # noqa: E402
    AttestedCredentialData,
    AuthenticationResponse,
    PublicKeyCredentialRpEntity,
    PublicKeyCredentialUserEntity,
    RegistrationResponse,
    UserVerificationRequirement,
)

RP_NAME = "Latch"


class PasskeyError(RuntimeError):
    """A passkey could not be checked. `code` says why."""

    def __init__(self, message: str, code: str = "format") -> None:
        super().__init__(message)
        self.code = code


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def b64url_decode(text: str) -> bytes:
    if not isinstance(text, str):
        raise PasskeyError("the value is not base64url text", "format")
    padded = text + "=" * (-len(text) % 4)
    try:
        return base64.urlsafe_b64decode(padded)
    except (ValueError, TypeError) as exc:
        raise PasskeyError("the value is not base64url text", "format") from exc


def server(rp_id: str, origins: list[str]) -> Fido2Server:
    """A relying party that accepts this laptop's app origin strings."""
    allowed = {origin for origin in origins if origin}
    return Fido2Server(
        PublicKeyCredentialRpEntity(id=rp_id, name=RP_NAME),
        verify_origin=lambda origin: origin in allowed,
        verify_top_origin=reject_cross_origin,
    )


def _user(user_id: bytes, user_name: str, display_name: str) -> PublicKeyCredentialUserEntity:
    return PublicKeyCredentialUserEntity(
        id=user_id, name=user_name, display_name=display_name
    )


def creation_options(
    server: Fido2Server, user_id: bytes, user_name: str, display_name: str = "Latch"
) -> tuple[dict, object]:
    """Options for a new passkey, and the state that checks the answer.

    The dict is already the WebAuthn JSON the phone wants, with a base64url
    challenge; fido2 encodes the bytes for us.
    """
    options, state = server.register_begin(
        _user(user_id, user_name, display_name),
        credentials=[],
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    return dict(options.public_key), state


def request_options(server: Fido2Server, credentials: list) -> tuple[dict, object]:
    """Options for using a stored passkey, and the state that checks the answer."""
    options, state = server.authenticate_begin(
        credentials, user_verification=UserVerificationRequirement.REQUIRED
    )
    return dict(options.public_key), state


def challenge_of(options: dict) -> str:
    challenge = options.get("challenge")
    if not isinstance(challenge, str) or not challenge:
        raise PasskeyError("the options carry no challenge", "challenge")
    return challenge


def credential_from_record(record: dict) -> AttestedCredentialData:
    try:
        return AttestedCredentialData(b64url_decode(record["credentialData"]))
    except KeyError as exc:
        raise PasskeyError("the record has no credential data", "format") from exc


def _wrap(exc: Exception) -> PasskeyError:
    message = str(exc) or exc.__class__.__name__
    low = message.lower()
    if "origin" in low:
        return PasskeyError(message, "origin")
    if "challenge" in low:
        return PasskeyError(message, "challenge")
    if "rp id" in low or "rp_id" in low or "relying party" in low:
        return PasskeyError(message, "rp")
    if "signature" in low or "verify" in low:
        return PasskeyError(message, "signature")
    return PasskeyError(message, "format")


def finish_registration(server: Fido2Server, state: object, response: dict) -> dict:
    """Check a new passkey and return the record fields the store keeps."""
    try:
        result = server.register_complete(state, RegistrationResponse.from_dict(response))
    except PasskeyError:
        raise
    except Exception as exc:
        raise _wrap(exc) from exc

    data = result.credential_data
    if data is None:
        raise PasskeyError("the answer carries no passkey", "format")
    return {
        "credentialId": b64url_encode(data.credential_id),
        "credentialData": b64url_encode(bytes(data)),
        "signCount": int(result.counter or 0),
    }


def finish_assertion(
    server: Fido2Server,
    state: object,
    credentials: list,
    response: dict,
    stored_sign_count: int = 0,
) -> int:
    """Check one sign-in answer and return the new sign count."""
    try:
        answer = AuthenticationResponse.from_dict(response)
    except Exception as exc:
        raise _wrap(exc) from exc

    try:
        server.authenticate_complete(state, credentials, answer)
    except PasskeyError:
        raise
    except Exception as exc:
        raise _wrap(exc) from exc

    count = int(answer.response.authenticator_data.counter or 0)
    if stored_sign_count and count and count <= stored_sign_count:
        raise PasskeyError("the sign count did not go up", "signcount")
    return count
