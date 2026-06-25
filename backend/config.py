from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    groq_api_key: str
    elevenlabs_api_key: str = ""
    elevenlabs_voice_id: str = ""
    use_elevenlabs: bool = False
    admin_pass: str = "workpodd2026"
    frontend_url: str = "http://localhost:3000"

    class Config:
        env_file = ".env"
        env_file_encoding = "utf-8"


settings = Settings()
