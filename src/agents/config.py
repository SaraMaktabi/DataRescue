"""Shared configuration for the local DataRescue agents."""

import os
from pathlib import Path

from dotenv import load_dotenv

# load_dotenv does not overwrite a value already supplied by the environment,
# which gives system variables precedence over the project .env file.
load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)

AGENT_MODEL = os.getenv("DATARESCUE_AGENT_MODEL", "qwen3:14b-q4_K_M")
OLLAMA_HOST = os.getenv("OLLAMA_HOST", "http://127.0.0.1:11434")
