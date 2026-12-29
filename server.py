"""Where Vercel finds the app. On your PC, start.bat runs app/__main__.py instead."""
from app.main import create_app

app = create_app()
