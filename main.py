
"""
main.py
FastAPI entry point & server bootstrap for game_2.
Manages GameServer lifespan (startup + graceful PostgreSQL shutdown flush),
mounts /static and /data assets, and attaches routers/game_2.py.
"""

from contextlib import asynccontextmanager
import logging
import os
from fastapi import FastAPI
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from services.app import config_server as CFG
from services.app.game_server import GameServer
from routers.game_2 import router as game_2_router

logging.basicConfig(
	level=logging.INFO,
	format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)


@asynccontextmanager
async def lifespan(app: FastAPI):
	seed_env = os.getenv("WORLD_SEED", "")
	world_seed = int(seed_env) if seed_env.isdigit() else CFG.DEFAULT_WORLD_SEED
	server = GameServer(world_seed=world_seed)
	app.state.game_server = server
	await server.start()
	try:
		yield
	finally:
		await server.stop()


app = FastAPI(title="game_2 Authoritative DOD Engine", lifespan=lifespan)

app.mount("/static", StaticFiles(directory="static"), name="static")
app.mount("/data", StaticFiles(directory="data"), name="data")
app.include_router(game_2_router)


@app.get("/")
async def root_redirect() -> RedirectResponse:
	return RedirectResponse(url="/game_2")


@app.get("/health")
async def health_check() -> dict:
	srv: GameServer = app.state.game_server
	return {
		"status": "ok",
		"world_tick": srv.systems.world_tick,
		"active_entities": srv.entities.active_count,
		"connected_players": len(srv.network.sessions),
	}


if __name__ == "__main__":
	import uvicorn
	port = int(os.getenv("PORT", "8000"))
	uvicorn.run("main:app", host="0.0.0.0", port=port, reload=False)














# import asyncio
# from contextlib import asynccontextmanager
# from fastapi import FastAPI, APIRouter, Request, WebSocket, WebSocketDisconnect
# from fastapi.responses import HTMLResponse
# from fastapi.staticfiles import StaticFiles
# from fastapi.templating import Jinja2Templates
# from dotenv import load_dotenv

# from services.app.game_server import server_registry, run_server_loop
# from services.app.network_server import on_connect, on_disconnect, on_message

# load_dotenv()

# @asynccontextmanager
# async def lifespan(app: FastAPI):
#     loop_task = asyncio.create_task(run_server_loop(server_registry, tick_rate=30))
#     yield
#     loop_task.cancel()

# app = FastAPI(lifespan=lifespan)
# router = APIRouter()

# app.mount("/static", StaticFiles(directory="static"), name="static")
# templates = Jinja2Templates(directory="templates")

# @router.get("/", response_class=HTMLResponse)
# async def get_game(request: Request):
#     response = templates.TemplateResponse(request, "game_2.html")
#     response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
#     response.headers["Pragma"] = "no-cache"
#     response.headers["Expires"] = "0"
#     return response


# @app.middleware("http")
# async def no_cache_js(request: Request, call_next):
#     response = await call_next(request)
#     if request.url.path.startswith("/static/js/"):
#         response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
#     return response


# @router.websocket("/ws")
# async def websocket_endpoint(websocket: WebSocket):
#     await on_connect(server_registry, websocket)
#     try:
#         while True:
#             data = await websocket.receive_text()
#             await on_message(server_registry, websocket, data)
#     except WebSocketDisconnect:
#         on_disconnect(server_registry, websocket)
#     except Exception as e:
#         print(f"⚠️ Unexpected WebSocket Error: {e}")
#         on_disconnect(server_registry, websocket)

# app.include_router(router)




