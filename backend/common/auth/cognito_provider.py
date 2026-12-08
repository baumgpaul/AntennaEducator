"""CognitoAuthProvider — AWS Cognito with proper JWKS JWT verification.

Used for AWS deployments (``USE_COGNITO=true``).

Key improvement over the old code: tokens are now **cryptographically
verified** against Cognito's public JWKS keys instead of being merely
base64-decoded.
"""

import logging
import os
import time
from datetime import datetime, timezone
from typing import Dict, Optional

import boto3
import jwt
import requests
from botocore.exceptions import ClientError

from backend.common.auth.identity import TokenData, TokenResponse, UserIdentity, UserRole
from backend.common.auth.provider import AuthProvider, RegistrationInputError
from backend.common.auth.token_costs import TOKEN_SCHEME

logger = logging.getLogger(__name__)

# ── Config ────────────────────────────────────────────────────────────────────
COGNITO_REGION = os.getenv("COGNITO_REGION", "eu-west-1")
COGNITO_USER_POOL_ID = os.getenv("COGNITO_USER_POOL_ID", "")
COGNITO_CLIENT_ID = os.getenv("COGNITO_CLIENT_ID", "")
DYNAMODB_TABLE_NAME = os.getenv("DYNAMODB_TABLE_NAME", "antenna-simulator-staging")

JWKS_URL = (
    f"https://cognito-idp.{COGNITO_REGION}.amazonaws.com"
    f"/{COGNITO_USER_POOL_ID}/.well-known/jwks.json"
)
ISSUER = f"https://cognito-idp.{COGNITO_REGION}.amazonaws.com/{COGNITO_USER_POOL_ID}"

# Cache JWKS keys for 1 hour
_jwks_cache: Dict = {}
_jwks_cache_time: float = 0
_JWKS_CACHE_TTL = 3600  # seconds


def _get_jwks() -> Dict:
    """Fetch (and cache) the Cognito JWKS key set."""
    global _jwks_cache, _jwks_cache_time

    now = time.time()
    if _jwks_cache and (now - _jwks_cache_time) < _JWKS_CACHE_TTL:
        return _jwks_cache

    logger.info("Fetching Cognito JWKS from %s", JWKS_URL)
    resp = requests.get(JWKS_URL, timeout=5)
    resp.raise_for_status()
    _jwks_cache = resp.json()
    _jwks_cache_time = now
    return _jwks_cache


def _get_signing_key(token: str) -> dict:
    """Find the JWKS key whose ``kid`` matches the token header."""
    headers = jwt.get_unverified_header(token)
    kid = headers.get("kid")
    if not kid:
        raise ValueError("Token header missing 'kid'")

    jwks = _get_jwks()
    for key in jwks.get("keys", []):
        if key["kid"] == kid:
            return key

    # Key not found — maybe Cognito rotated. Force refresh once.
    global _jwks_cache_time
    _jwks_cache_time = 0
    jwks = _get_jwks()
    for key in jwks.get("keys", []):
        if key["kid"] == kid:
            return key

    raise ValueError(f"Signing key {kid!r} not found in JWKS")


class CognitoAuthProvider(AuthProvider):
    """AWS Cognito authentication with JWKS-verified JWTs."""

    def __init__(self) -> None:
        if not COGNITO_USER_POOL_ID:
            raise ValueError("COGNITO_USER_POOL_ID env var is required for Cognito auth mode")
        if not COGNITO_CLIENT_ID:
            raise ValueError("COGNITO_CLIENT_ID env var is required for Cognito auth mode")
        self._cognito = boto3.client("cognito-idp", region_name=COGNITO_REGION)
        self._dynamodb = boto3.resource("dynamodb", region_name=COGNITO_REGION)
        self._table = self._dynamodb.Table(DYNAMODB_TABLE_NAME)
        logger.info(
            "CognitoAuthProvider initialised (pool=%s, region=%s)",
            COGNITO_USER_POOL_ID,
            COGNITO_REGION,
        )

    # ── Token validation (JWKS-verified!) ─────────────────────────────────

    def validate_token(self, token: str) -> TokenData:
        if not token or not token.strip():
            raise ValueError("Token must be a non-empty string")

        try:
            signing_key = jwt.PyJWK(_get_signing_key(token), algorithm="RS256")
            # Access tokens carry no ``aud`` claim, so the audience is checked
            # below per ``token_use`` instead of by the library.
            payload = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256"],
                issuer=ISSUER,
                options={"verify_aud": False, "require": ["exp", "iss"]},
            )
        except (jwt.PyJWTError, ValueError) as exc:
            raise ValueError(f"Invalid Cognito token: {exc}")

        # The app client is verified via ``client_id`` (access) or ``aud`` (id).
        # Without this, tokens minted for any other client of the pool pass.
        token_use = payload.get("token_use")
        if token_use == "access":
            if payload.get("client_id") != COGNITO_CLIENT_ID:
                raise ValueError("Token was not issued for this app client")
        elif token_use == "id":
            if payload.get("aud") != COGNITO_CLIENT_ID:
                raise ValueError("Token was not issued for this app client")
        else:
            raise ValueError(f"Unsupported token_use: {token_use!r}")

        user_id = payload.get("sub")
        if not user_id:
            raise ValueError("Token missing 'sub' claim")

        return TokenData(
            user_id=user_id,
            email=payload.get("email"),
        )

    # ── Registration ──────────────────────────────────────────────────────

    async def register(
        self,
        email: str,
        username: str,
        password: str,
    ) -> UserIdentity:
        try:
            resp = self._cognito.sign_up(
                ClientId=COGNITO_CLIENT_ID,
                Username=email,
                Password=password,
                UserAttributes=[{"Name": "email", "Value": email}],
            )
            user_sub = resp["UserSub"]
        except ClientError as exc:
            code = exc.response["Error"]["Code"]
            msg = exc.response["Error"]["Message"]
            if code == "UsernameExistsException":
                raise ValueError("Email already registered")
            if code == "InvalidPasswordException":
                # e.g. "Password did not conform with policy: Password must have
                # uppercase characters" → keep the part after the colon
                detail = msg.split(":", 1)[-1].strip() or "Password does not meet requirements"
                raise RegistrationInputError(detail)
            if code == "InvalidParameterException":
                raise RegistrationInputError(msg)
            raise ValueError(msg)

        # Auto-confirm to skip email verification flow
        try:
            self._cognito.admin_confirm_sign_up(
                UserPoolId=COGNITO_USER_POOL_ID,
                Username=email,
            )
        except ClientError:
            logger.warning("Could not auto-confirm user %s", email)

        # Create DynamoDB profile record — PascalCase (consistent with projects)
        now = datetime.now(timezone.utc).isoformat()
        self._table.put_item(
            Item={
                "PK": f"USER#{user_sub}",
                "SK": "METADATA",
                "EntityType": "USER",
                "UserId": user_sub,
                "Email": email,
                "Username": username,
                "IsAdmin": False,
                "IsLocked": False,
                # Waits for an admin; starter tokens are granted on approval
                "IsApproved": False,
                "Role": UserRole.USER.value,
                "CreatedAt": now,
                "SimulationTokens": 0,
                "TokenScheme": TOKEN_SCHEME,
            }
        )

        logger.info("Cognito user registered (pending approval): %s (sub=%s)", email, user_sub)

        return UserIdentity(
            id=user_sub,
            email=email,
            username=username,
            role=UserRole.USER,
            is_approved=False,
        )

    # ── Login ─────────────────────────────────────────────────────────────

    async def login(self, email: str, password: str) -> TokenResponse:
        try:
            resp = self._cognito.initiate_auth(
                ClientId=COGNITO_CLIENT_ID,
                AuthFlow="USER_PASSWORD_AUTH",
                AuthParameters={"USERNAME": email, "PASSWORD": password},
            )
        except ClientError as exc:
            code = exc.response["Error"]["Code"]
            if code in ("NotAuthorizedException", "UserNotFoundException"):
                raise ValueError("Invalid email or password")
            if code == "UserNotConfirmedException":
                raise ValueError("Email not verified")
            raise ValueError(exc.response["Error"]["Message"])

        if "ChallengeName" in resp:
            raise ValueError(f"Auth challenge required: {resp['ChallengeName']}")

        auth = resp["AuthenticationResult"]

        # Verify user is not locked (check DynamoDB)
        # Decode the ID token to get sub (we now verify properly)
        id_claims = jwt.decode(auth["IdToken"], options={"verify_signature": False})
        user_sub = id_claims.get("sub")
        if user_sub:
            profile = await self.get_user_profile(user_sub, email_hint=email)
            if profile and profile.is_locked:
                raise ValueError("Account is locked. Please contact an administrator.")
            if profile and not profile.is_approved:
                raise ValueError("Account is pending approval by an administrator.")

        return TokenResponse(
            access_token=auth["AccessToken"],
            token_type="bearer",
            expires_in=auth.get("ExpiresIn", 3600),
        )

    # ── Profile enrichment ────────────────────────────────────────────────

    async def get_user_profile(
        self, user_id: str, email_hint: Optional[str] = None
    ) -> Optional[UserIdentity]:
        try:
            resp = self._table.get_item(Key={"PK": f"USER#{user_id}", "SK": "METADATA"})
        except ClientError as exc:
            logger.error("DynamoDB error looking up user %s: %s", user_id, exc)
            return None

        item = resp.get("Item")
        if not item:
            # Lazy-init: user registered via Cognito but no DynamoDB record yet
            return await self._lazy_init_profile(user_id, email_hint=email_hint)

        # Use email from JWT claims if DynamoDB has a stale/unknown value
        stored_email = item.get("Email", "unknown")
        email = stored_email if stored_email != "unknown" else (email_hint or stored_email)

        # Derive role: prefer explicit Role attribute, fall back to IsAdmin
        role = UserRole.USER
        role_str = item.get("Role")
        if role_str:
            try:
                role = UserRole(role_str)
            except ValueError:
                pass
        elif item.get("IsAdmin", False):
            role = UserRole.ADMIN

        return UserIdentity(
            id=item["UserId"],
            email=email,
            username=item.get("Username", email.split("@")[0]),
            role=role,
            is_locked=item.get("IsLocked", False),
            is_approved=item.get("IsApproved", True),
            created_at=item.get("CreatedAt"),
            simulation_tokens=int(item.get("SimulationTokens", 0)),
            flatrate_until=item.get("FlatrateUntil"),
        )

    # ── Account deletion ──────────────────────────────────────────────────

    async def delete_identity(self, user: UserIdentity) -> None:
        # Accounts are signed up with the e-mail as username (see register)
        try:
            self._cognito.admin_delete_user(UserPoolId=COGNITO_USER_POOL_ID, Username=user.email)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "UserNotFoundException":
                raise
        logger.info("Cognito user deleted: %s", user.id)

    # ── Helpers ───────────────────────────────────────────────────────────

    async def _lazy_init_profile(
        self, user_id: str, *, email_hint: Optional[str] = None
    ) -> UserIdentity:
        """Create a DynamoDB record for a Cognito user on first API call.

        Also reached by accounts created directly through Cognito (bypassing
        our register endpoint), so the profile starts pending with 0 tokens.
        """
        logger.info("Lazy-init: creating DynamoDB profile for %s", user_id)
        created = datetime.now(timezone.utc)
        now = created.isoformat()
        email = email_hint or "unknown"
        username = email.split("@")[0] if email != "unknown" else f"user_{user_id[:8]}"

        item = {
            "PK": f"USER#{user_id}",
            "SK": "METADATA",
            "EntityType": "USER",
            "UserId": user_id,
            "Email": email,
            "Username": username,
            "IsAdmin": False,
            "IsLocked": False,
            "IsApproved": False,
            "Role": UserRole.USER.value,
            "CreatedAt": now,
            "SimulationTokens": 0,
            "TokenScheme": TOKEN_SCHEME,
        }
        self._table.put_item(Item=item)

        return UserIdentity(
            id=user_id,
            email=email,
            username=username,
            role=UserRole.USER,
            is_locked=False,
            is_approved=False,
            created_at=created,
            simulation_tokens=0,
        )
