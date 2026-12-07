from typing import Literal
import asyncio, secrets, hmac
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from app.core.config import settings
from app.core.rate_limit import rate_limit, client_ip
import uuid
from fastapi import HTTPException
from sqlalchemy.future import select
from app.core.security import TokenData, decode_token, get_current_user_allow_lapsed, oauth2_scheme
from app.core.tenant import get_shared_session_maker, get_redis_client
from app.services import sessions as session_service
from app.schemas.auth import VendorSignupRequest, LoginRequest, TokenResponse, RefreshRequest, ChangePasswordRequest
from app.services import auth_service
from app.models import GlobalUser, TenantUser
from app.core.security import hash_password_async
from sqlalchemy import func
import logging

logger = logging.getLogger("bizsuit")
router = APIRouter(prefix="/auth", tags=["Auth"])

@router.post("/register", response_model=TokenResponse)
async def register(request: Request, data: VendorSignupRequest):
    await rate_limit(request, requests=5, window=300)
    logger.info("[Auth] Attempting signup")
    return await auth_service.register_vendor(data, request.headers.get("user-agent"), client_ip(request))

@router.post("/login", response_model=TokenResponse)
async def login(request: Request, data: LoginRequest):
    # A whole shop (many tills, tablets, waiters' phones) shares one public IP: the IP limit is generous;
    # brute force is stopped per account below
    await rate_limit(request, requests=60, window=60)
    # Also limit per account so a botnet can't brute-force one password from many IPs
    per_account = 20 if settings.ENVIRONMENT == "production" else 300
    await rate_limit(request, requests=per_account, window=900, key=f"login-account:{data.email.strip().lower()}")
    try:
        result = await auth_service.authenticate_user(data, request.headers.get("user-agent"), client_ip(request))
        logger.info("[Auth] login_success")
        return result
    except Exception:
        logger.warning(f"[Auth] login_failed from {client_ip(request)}")
        raise

@router.post("/refresh", response_model=TokenResponse)
async def refresh(request: Request, data: RefreshRequest):
    await rate_limit(request, requests=300, window=60)  # every device of a busy shop refreshes through one IP
    return await auth_service.refresh_token(data)

@router.get("/me")
async def me(current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    return await auth_service.me(current_user.user_id)

class DeleteAccountRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)
    confirm: Literal["DELETE"]

@router.post("/delete-account")
async def delete_account(request: Request, data: DeleteAccountRequest, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    await rate_limit(request, requests=5, window=300, key=f"delete-account:{current_user.user_id}")
    return await auth_service.delete_account(current_user.user_id, data.password)


class ForgotPasswordRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)

class ResetPasswordRequest(BaseModel):
    email: str = Field(min_length=5, max_length=254)
    code: str = Field(pattern=r"^\d{6}$")
    new_password: str = Field(min_length=8, max_length=64)

@router.post("/forgot-password")
async def forgot_password(request: Request, data: ForgotPasswordRequest):
    """Send a short-lived one-time password reset code without revealing whether an email exists."""
    await rate_limit(request, requests=4, window=900, key=f"forgot-password:{data.email.strip().lower()}")
    if not settings.SMTP_HOST:
        raise HTTPException(status_code=503, detail="Password reset email is not configured on this server yet. Please contact your BIZsuit administrator.")
    email = data.email.strip().lower()
    async with get_shared_session_maker()() as db:
        user = (await db.execute(select(GlobalUser).where(func.lower(GlobalUser.email) == email, GlobalUser.is_active == True))).scalars().first()
    if user:
        code = f"{secrets.randbelow(1_000_000):06d}"
        redis = await get_redis_client()
        await redis.setex(f"password_reset:{email}", 600, code)
        from app.services.email.service import _send_smtp
        subject = "Your BIZsuit password reset code"
        body = f"Your BIZsuit password reset code is {code}. It expires in 10 minutes. If you did not request this, ignore this email."
        await asyncio.to_thread(_send_smtp, email, subject, f"<p>{body}</p>", body, settings.SMTP_FROM_NAME, None)
    return {"success": True, "message": "If an active account exists for this email, a reset code has been sent."}

@router.post("/reset-password")
async def reset_password(request: Request, data: ResetPasswordRequest):
    await rate_limit(request, requests=8, window=900, key=f"reset-password:{data.email.strip().lower()}")
    email = data.email.strip().lower()
    redis = await get_redis_client()
    key = f"password_reset:{email}"
    stored = await redis.get(key)
    if not stored or not hmac.compare_digest(str(stored), data.code):
        raise HTTPException(status_code=400, detail="The reset code is invalid or has expired. Request a new code.")
    async with get_shared_session_maker()() as db:
        user = (await db.execute(select(GlobalUser).where(func.lower(GlobalUser.email) == email, GlobalUser.is_active == True))).scalars().first()
        if not user:
            await redis.delete(key)
            raise HTTPException(status_code=400, detail="The reset code is invalid or has expired. Request a new code.")
        hashed = await hash_password_async(data.new_password)
        user.password_hash = hashed
        memberships = (await db.execute(select(TenantUser).where(func.lower(TenantUser.username) == email))).scalars().all()
        for membership in memberships:
            membership.password_hash = hashed
        from app.services.sessions import revoke
        await revoke(db, reason="Password reset", user_id=user.id)
        await db.commit()
    await redis.delete(key)
    return {"success": True}


class CreateBusinessRequest(BaseModel):
    business_name: str = Field(min_length=2, max_length=100)
    business_type: Literal["restaurant", "retail", "cloud_kitchen", "cafe"] = "restaurant"

class SwitchBusinessRequest(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=64)

@router.get("/businesses")
async def list_businesses(current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    return await auth_service.list_user_businesses(current_user.user_id)

@router.post("/switch-business", response_model=TokenResponse)
async def switch_business(request: Request, data: SwitchBusinessRequest, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    return await auth_service.switch_user_business(current_user.user_id, data.tenant_id, request.headers.get("user-agent"), client_ip(request))

@router.post("/businesses", response_model=TokenResponse)
async def create_business(request: Request, data: CreateBusinessRequest, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    if current_user.role != "owner":
        raise HTTPException(status_code=403, detail="Only a business owner can add another business to this account")
    return await auth_service.create_business_for_user(current_user.user_id, data.business_name, data.business_type, request.headers.get("user-agent"), client_ip(request))



class UpdateProfilePhotoRequest(BaseModel):
    # Compact JPEG data URL produced by the mobile app's image manipulator.
    profile_photo: str | None = Field(None, max_length=700_000)

@router.put("/profile-photo")
async def update_profile_photo(data: UpdateProfilePhotoRequest, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    """Update or remove the signed-in user's personal profile photo across their businesses."""
    photo = data.profile_photo
    if photo is not None and not photo.startswith("data:image/jpeg;base64,"):
        raise HTTPException(status_code=422, detail="Please upload a valid JPEG profile photo.")
    async with get_shared_session_maker()() as db:
        user = await db.get(GlobalUser, current_user.user_id)
        if not user:
            raise HTTPException(status_code=404, detail="Account not found.")
        user.profile_photo = photo
        await db.commit()
    return {"success": True, "profile_photo": photo}

@router.post("/change-password")
async def change_password(request: Request, data: ChangePasswordRequest, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    await rate_limit(request, requests=5, window=300, key=f"change-password:{current_user.user_id}")
    await auth_service.change_password(current_user.user_id, data, keep_session_id=current_user.session_id)
    return {"success": True}

@router.post("/logout")
async def logout(token: str = Depends(oauth2_scheme)):
    """Sign this device out on the server too (its tokens stop working everywhere). Works for business and platform logins,
    and for a business that is locked or was signed out already."""
    try:
        session_id = decode_token(token, "access").get("sid")
    except HTTPException:
        return {"success": True}  # already expired / invalid: nothing to end
    if session_id:
        async with get_shared_session_maker()() as db:
            await session_service.revoke(db, reason="Signed out", session_ids=[session_id])
            await db.commit()
    return {"success": True}

@router.get("/sessions")
async def my_sessions(current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    """Devices where this login is signed in."""
    from app.models import UserSession
    async with get_shared_session_maker()() as db:
        rows = (await db.execute(select(UserSession).where(UserSession.user_id == current_user.user_id, UserSession.revoked_at.is_(None))
                                 .order_by(UserSession.last_seen_at.desc().nullslast()).limit(50))).scalars().all()
    return [{**session_service.serialize_session(r), "current": str(r.id) == str(current_user.session_id)} for r in rows]

@router.delete("/sessions/{session_id}")
async def end_session(session_id: uuid.UUID, current_user: TokenData = Depends(get_current_user_allow_lapsed)):
    async with get_shared_session_maker()() as db:
        n = await session_service.revoke(db, reason="Signed out from another device", session_ids=[session_id], user_id=current_user.user_id)
        await db.commit()
    if not n:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"success": True}
