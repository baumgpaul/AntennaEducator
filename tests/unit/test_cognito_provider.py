"""Tests for CognitoAuthProvider — fail-fast validation and init."""

import os
from unittest.mock import patch

import pytest


class TestCognitoProviderInit:
    """Cognito provider must fail fast on missing config."""

    @patch.dict(
        os.environ,
        {"COGNITO_USER_POOL_ID": "", "COGNITO_CLIENT_ID": "some-client-id"},
    )
    def test_missing_user_pool_id_raises(self):
        # Must reimport to pick up env changes in module-level vars
        import importlib

        import backend.common.auth.cognito_provider as mod

        importlib.reload(mod)
        with pytest.raises(ValueError, match="COGNITO_USER_POOL_ID"):
            mod.CognitoAuthProvider()

    @patch.dict(
        os.environ,
        {"COGNITO_USER_POOL_ID": "eu-west-1_abc", "COGNITO_CLIENT_ID": ""},
    )
    def test_missing_client_id_raises(self):
        import importlib

        import backend.common.auth.cognito_provider as mod

        importlib.reload(mod)
        with pytest.raises(ValueError, match="COGNITO_CLIENT_ID"):
            mod.CognitoAuthProvider()

    @patch.dict(
        os.environ,
        {
            "COGNITO_USER_POOL_ID": "eu-west-1_testpool",
            "COGNITO_CLIENT_ID": "test-client-id",
        },
    )
    @patch("boto3.client")
    @patch("boto3.resource")
    def test_valid_config_initialises(self, mock_resource, mock_client):
        import importlib

        import backend.common.auth.cognito_provider as mod

        importlib.reload(mod)
        provider = mod.CognitoAuthProvider()
        assert provider is not None


# ── Token validation ──────────────────────────────────────────────────────────

_CLIENT_ID = "test-client-id"
_POOL_ID = "eu-west-1_testpool"
_ISSUER = f"https://cognito-idp.eu-west-1.amazonaws.com/{_POOL_ID}"


@pytest.fixture(scope="module")
def rsa_keys():
    """An RSA key pair standing in for Cognito's JWKS signing key."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from jwt.algorithms import RSAAlgorithm

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    public_jwk = RSAAlgorithm.to_jwk(key.public_key(), as_dict=True)
    public_jwk["kid"] = "test-kid"
    return private_pem, public_jwk


@pytest.fixture
def provider(rsa_keys):
    import backend.common.auth.cognito_provider as mod

    _, public_jwk = rsa_keys
    with (
        patch.object(mod, "COGNITO_USER_POOL_ID", _POOL_ID),
        patch.object(mod, "COGNITO_CLIENT_ID", _CLIENT_ID),
        patch.object(mod, "ISSUER", _ISSUER),
        patch.object(mod, "_get_signing_key", return_value=public_jwk),
        patch("boto3.client"),
        patch("boto3.resource"),
    ):
        yield mod.CognitoAuthProvider()


def _sign(rsa_keys, **claims) -> str:
    from datetime import datetime, timedelta, timezone

    import jwt

    private_pem, _ = rsa_keys
    payload = {
        "sub": "user-sub-1",
        "iss": _ISSUER,
        "exp": datetime.now(timezone.utc) + timedelta(hours=1),
        **claims,
    }
    return jwt.encode(payload, private_pem, algorithm="RS256", headers={"kid": "test-kid"})


class TestCognitoValidateToken:
    def test_id_token_for_our_client_accepted(self, provider, rsa_keys):
        token = _sign(rsa_keys, token_use="id", aud=_CLIENT_ID, email="a@b.com")
        data = provider.validate_token(token)
        assert data.user_id == "user-sub-1"
        assert data.email == "a@b.com"

    def test_access_token_for_our_client_accepted(self, provider, rsa_keys):
        token = _sign(rsa_keys, token_use="access", client_id=_CLIENT_ID)
        assert provider.validate_token(token).user_id == "user-sub-1"

    def test_access_token_for_other_client_rejected(self, provider, rsa_keys):
        token = _sign(rsa_keys, token_use="access", client_id="some-other-client")
        with pytest.raises(ValueError, match="app client"):
            provider.validate_token(token)

    def test_id_token_for_other_client_rejected(self, provider, rsa_keys):
        token = _sign(rsa_keys, token_use="id", aud="some-other-client")
        with pytest.raises(ValueError, match="app client"):
            provider.validate_token(token)

    def test_missing_token_use_rejected(self, provider, rsa_keys):
        token = _sign(rsa_keys, client_id=_CLIENT_ID)
        with pytest.raises(ValueError, match="token_use"):
            provider.validate_token(token)

    def test_wrong_issuer_rejected(self, provider, rsa_keys):
        token = _sign(
            rsa_keys,
            token_use="access",
            client_id=_CLIENT_ID,
            iss="https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_otherpool",
        )
        with pytest.raises(ValueError, match="Invalid Cognito token"):
            provider.validate_token(token)

    def test_expired_token_rejected(self, provider, rsa_keys):
        from datetime import datetime, timedelta, timezone

        token = _sign(
            rsa_keys,
            token_use="access",
            client_id=_CLIENT_ID,
            exp=datetime.now(timezone.utc) - timedelta(minutes=5),
        )
        with pytest.raises(ValueError, match="Invalid Cognito token"):
            provider.validate_token(token)

    def test_wrong_signing_key_rejected(self, provider):
        other = _sign(_other_keys(), token_use="access", client_id=_CLIENT_ID)
        with pytest.raises(ValueError, match="Invalid Cognito token"):
            provider.validate_token(other)

    def test_hs256_token_rejected(self, provider):
        """Algorithm confusion: an HMAC token must not pass RS256 verification."""
        import jwt

        token = jwt.encode(
            {"sub": "x", "iss": _ISSUER, "token_use": "access", "client_id": _CLIENT_ID},
            "a-shared-secret-that-is-long-enough-for-hs256",
            algorithm="HS256",
            headers={"kid": "test-kid"},
        )
        with pytest.raises(ValueError, match="Invalid Cognito token"):
            provider.validate_token(token)


def _other_keys():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    return pem, None


# ── Registration ──────────────────────────────────────────────────────────────


def _client_error(code: str, message: str):
    from botocore.exceptions import ClientError

    return ClientError({"Error": {"Code": code, "Message": message}}, "SignUp")


class TestCognitoRegister:
    """The SPA registers through the backend, which also writes the pending profile."""

    @pytest.mark.asyncio
    async def test_register_writes_pending_profile(self, provider):
        provider._cognito.sign_up.return_value = {"UserSub": "sub-new"}

        user = await provider.register("new@uni.example", "newbie", "Str0ngPwd")

        assert user.is_approved is False
        item = provider._table.put_item.call_args.kwargs["Item"]
        assert item["PK"] == "USER#sub-new"
        assert item["IsApproved"] is False
        assert item["Email"] == "new@uni.example"
        assert item["Username"] == "newbie"

    @pytest.mark.asyncio
    async def test_password_policy_message_is_kept(self, provider):
        from backend.common.auth.provider import RegistrationInputError

        provider._cognito.sign_up.side_effect = _client_error(
            "InvalidPasswordException",
            "Password did not conform with policy: Password must have uppercase characters",
        )
        with pytest.raises(RegistrationInputError, match="^Password must have uppercase"):
            await provider.register("new@uni.example", "newbie", "weakpass1")
        provider._table.put_item.assert_not_called()

    @pytest.mark.asyncio
    async def test_duplicate_email_is_a_plain_value_error(self, provider):
        from backend.common.auth.provider import RegistrationInputError

        provider._cognito.sign_up.side_effect = _client_error(
            "UsernameExistsException", "An account with the given email already exists."
        )
        with pytest.raises(ValueError) as info:
            await provider.register("old@uni.example", "again", "Str0ngPwd")
        assert not isinstance(info.value, RegistrationInputError)
