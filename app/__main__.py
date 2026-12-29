"""Starts the app and opens it in the browser once it is ready:  python -m app"""
import socket
import threading
import webbrowser

import uvicorn

HOST, PORT = "127.0.0.1", 8000
URL = f"http://localhost:{PORT}"


class Server(uvicorn.Server):
    async def startup(self, *args, **kwargs):
        await super().startup(*args, **kwargs)
        if self.started:
            print(f"\n  The app is running at {URL}\n  Keep this window open while you use it. Close it to stop.\n", flush=True)
            threading.Thread(target=webbrowser.open, args=(URL,), daemon=True).start()


def main() -> int:
    with socket.socket() as s:
        s.settimeout(1)
        if s.connect_ex((HOST, PORT)) == 0:
            print(f"Something is already running at {URL}. If it's this app, just open that address.")
            print("Otherwise close the other window and run start.bat again.")
            return 1
    Server(uvicorn.Config("app.main:create_app", factory=True, host=HOST, port=PORT, log_level="warning")).run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
