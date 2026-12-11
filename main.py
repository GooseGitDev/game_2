import asyncio
from contextlib import asynccontextmanager
from fastapi import FastAPI, APIRouter, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from dotenv import load_dotenv

from services.app.game_server import server_registry, run_server_loop
from services.app.network_server import on_connect, on_disconnect, on_message

load_dotenv()

@asynccontextmanager
async def lifespan(app: FastAPI):
    loop_task = asyncio.create_task(run_server_loop(server_registry, tick_rate=30))
    yield
    loop_task.cancel()

app = FastAPI(lifespan=lifespan)
router = APIRouter()

app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")

@router.get("/", response_class=HTMLResponse)
async def get_game(request: Request):
    response = templates.TemplateResponse(request, "game_2.html")
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response


@app.middleware("http")
async def no_cache_js(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static/js/"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return response


@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await on_connect(server_registry, websocket)
    try:
        while True:
            data = await websocket.receive_text()
            await on_message(server_registry, websocket, data)
    except WebSocketDisconnect:
        on_disconnect(server_registry, websocket)
    except Exception as e:
        print(f"⚠️ Unexpected WebSocket Error: {e}")
        on_disconnect(server_registry, websocket)

app.include_router(router)




