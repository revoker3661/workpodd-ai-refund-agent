import base64
import httpx
from config import settings


async def transcribe_audio(audio_bytes: bytes, filename: str = "audio.webm") -> str:
    """Groq Whisper STT — converts audio blob to text."""
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {settings.groq_api_key}"},
            files={"file": (filename, audio_bytes, "audio/webm")},
            data={"model": "whisper-large-v3", "response_format": "json"},
        )
        response.raise_for_status()
        return response.json()["text"]


async def generate_speech(text: str) -> str | None:
    """ElevenLabs TTS — returns base64-encoded MP3 or None if disabled."""
    if not settings.use_elevenlabs or not settings.elevenlabs_api_key:
        return None

    voice_id = settings.elevenlabs_voice_id or "21m00Tcm4TlvDq8ikWAM"  # default: Rachel

    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.post(
            f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}",
            headers={
                "xi-api-key": settings.elevenlabs_api_key,
                "Content-Type": "application/json",
            },
            json={
                "text": text,
                "model_id": "eleven_turbo_v2_5",
                "voice_settings": {"stability": 0.5, "similarity_boost": 0.75},
            },
        )
        response.raise_for_status()
        return base64.b64encode(response.content).decode("utf-8")
