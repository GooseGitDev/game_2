"""
routers/game_2.py
HTTP page delivery and binary WebSocket endpoint with Supabase JWT verification.
"""

import logging
import os
import struct
from typing import Optional
from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates

try:
	import jwt
except ImportError:
	jwt = None

from services.app import config_server as CFG

logger = logging.getLogger("game_2.router")
router = APIRouter()
templates = Jinja2Templates(directory="templates")

AUTH_HDR_STRUCT = struct.Struct("<BIH")  # OpCode:u8, ClientTick:u32, JwtLen:u16 (7 bytes)


def verify_supabase_jwt(token: str) -> Optional[str]:
	"""
	Validates a Supabase access_token JWT and returns the authenticated user's 'sub' UUID.
	Falls back to dev-token parsing only when SUPABASE_JWT_SECRET is not configured.
	"""
	secret = os.getenv("SUPABASE_JWT_SECRET", "")
	if not token:
		return None

	if secret and jwt is not None:
		try:
			payload = jwt.decode(
				token,
				secret,
				algorithms=["HS256"],
				options={"verify_aud": False}
			)
			sub = payload.get("sub")
			return str(sub) if sub else None
		except Exception as exc:
			logger.warning("Rejected invalid Supabase JWT: %s", exc)
			return None

	# Local development fallback when SUPABASE_JWT_SECRET is unset
	if token.startswith("dev:"):
		return token[4:].strip() or "dev_player_1"
	if jwt is not None:
		try:
			unverified = jwt.decode(token, options={"verify_signature": False})
			sub = unverified.get("sub")
			if sub:
				return str(sub)
		except Exception:
			pass
	return "dev_guest_player"


@router.get("/game_2", response_class=HTMLResponse)
async def get_game_2_page(request: Request) -> HTMLResponse:
	return templates.TemplateResponse(
		request=request,
		name="game_2.html",
		context={
			"supabase_url": os.getenv("SUPABASE_URL", ""),
			"supabase_anon_key": os.getenv("SUPABASE_ANON_KEY", "")
		}
	)


@router.websocket("/ws/game_2")
async def websocket_game_2(websocket: WebSocket) -> None:
	await websocket.accept()
	game_server = websocket.app.state.game_server
	user_id: Optional[str] = None

	try:
		# First frame must be binary OP_C_AUTH containing the Supabase JWT
		first_frame = await websocket.receive_bytes()
		if len(first_frame) < AUTH_HDR_STRUCT.size:
			await websocket.close(code=4001, reason="Malformed auth frame")
			return

		op, _, jwt_len = AUTH_HDR_STRUCT.unpack_from(first_frame, 0)
		if op != CFG.OP_C_AUTH or len(first_frame) < AUTH_HDR_STRUCT.size + jwt_len:
			await websocket.close(code=4002, reason="Expected OP_C_AUTH")
			return

		token_bytes = first_frame[AUTH_HDR_STRUCT.size : AUTH_HDR_STRUCT.size + jwt_len]
		token_str = token_bytes.decode("utf-8", errors="ignore").strip()

		user_id = verify_supabase_jwt(token_str)
		if not user_id:
			await websocket.close(code=4003, reason="Invalid or expired Supabase JWT")
			return

		await game_server.on_client_authenticated(user_id, websocket)

		while True:
			data = await websocket.receive_bytes()
			await game_server.handle_client_packet(user_id, data)

	except WebSocketDisconnect:
		pass
	except Exception as exc:
		logger.error("WebSocket error for user %s: %s", user_id, exc)
	finally:
		if user_id:
			game_server.on_client_disconnected(user_id)



















# from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
# from fastapi.responses import HTMLResponse
# from fastapi.templating import Jinja2Templates
# from services.app.game_server import game_server

# router = APIRouter()
# templates = Jinja2Templates(directory="templates")

# @router.get("/", response_class=HTMLResponse)
# async def get_game(request: Request):
#     # Pass arguments strictly by position: (request, template_name, context_dict)
#     return templates.TemplateResponse(request, "game_2.html", {})


# @router.websocket("/ws")
# async def websocket_endpoint(websocket: WebSocket):
#     await game_server.connect(websocket)
#     try:
#         while True:
#             # Wait for any messages from the player
#             data = await websocket.receive_text()
#             await game_server.handle_message(websocket, data)
#     except WebSocketDisconnect:
#         game_server.disconnect(websocket)
