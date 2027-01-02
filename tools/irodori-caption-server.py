"""Unified dual-engine (Irodori-TTS v4.1-Small + v5-Small) OpenAI & Gradio TTS server."""

import argparse
import atexit
import io
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
from threading import Lock
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request as UrlRequest, urlopen


ROOT_DIR = Path(__file__).resolve().parent.parent

CHARACTER_LORA_MAP = {
    "fktn": "kotone_lora",
    "hski": "saki_lora",
    "ttmr": "temari_lora",
    "amao": "mao_lora",
    "kllj": "lilja_lora",
    "kcna": "china_lora",
    "ssmk": "sumika_lora",
    "shro": "hiro_lora",
    "hrnm": "rinami_lora",
    "hume": "ume_lora",
    "jsna": "sena_lora",
    "hmsz": "misuzu_lora",
    "atbm": "tsubame_lora",
    "hkne": "kanae_lora",
    "krnh": "rinha_lora",
    "nasr": "asari_lora",
}


def _configure_env(hf_cache: Path) -> None:
    cache_root = hf_cache.parent
    for key, path in (
        ("HF_HOME", hf_cache),
        ("TORCH_HOME", cache_root / "torch"),
        ("GRADIO_TEMP_DIR", cache_root / "gradio"),
        ("TMP", cache_root / "tmp"),
        ("TEMP", cache_root / "tmp"),
    ):
        path.mkdir(parents=True, exist_ok=True)
        os.environ[key] = str(path)

    os.environ["GRADIO_ANALYTICS_ENABLED"] = "False"
    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
    os.environ.setdefault("NO_PROXY", "localhost,127.0.0.1,::1")

    proxy_ok = False
    try:
        with socket.create_connection(("127.0.0.1", 7897), timeout=0.2):
            proxy_ok = True
    except OSError:
        proxy_ok = False

    if proxy_ok:
        os.environ.setdefault("HTTP_PROXY", "http://127.0.0.1:7897")
        os.environ.setdefault("HTTPS_PROXY", "http://127.0.0.1:7897")
    else:
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            os.environ.pop(key, None)
        os.environ["HF_HUB_OFFLINE"] = "1"


def _load_character_defaults(config_path: Path) -> tuple[dict[str, str], dict[str, str]]:
    default_captions: dict[str, str] = {}
    alias_to_id: dict[str, str] = {}
    if not config_path.is_file():
        return default_captions, alias_to_id
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
    except Exception:
        return default_captions, alias_to_id

    for char in data.get("characters", []):
        cid = str(char.get("id") or "").strip()
        if not cid:
            continue
        default_captions[cid] = str(char.get("defaultCaption") or "").strip()
        alias_to_id[cid.lower()] = cid
        for alias in char.get("aliases", []):
            a = str(alias or "").strip().lower()
            if a and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", a):
                alias_to_id[a] = cid
    return default_captions, alias_to_id


def _detect_lora_engine(lora_dir: Path) -> str:
    cfg_path = lora_dir / "adapter_config.json"
    if cfg_path.is_file():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            target_modules = str(cfg.get("target_modules") or "")
            if "voice|style" in target_modules or "wk_latent" in target_modules:
                return "v5"
        except Exception:
            pass
    return "v4"


def _build_voice_registry(
    ttsmodel_dir: Path,
    voices_dir: Path,
    default_captions: dict[str, str],
    alias_to_id: dict[str, str],
) -> tuple[dict[str, dict], dict[str, dict]]:
    canonical: dict[str, dict] = {}

    for cid, folder_name in CHARACTER_LORA_MAP.items():
        pack_dir = ttsmodel_dir / folder_name
        small_dir = pack_dir / "small"
        if not (small_dir / "adapter_config.json").is_file() or not (small_dir / "adapter_model.safetensors").is_file():
            continue
        ref_dir = pack_dir / "reference"
        ref_latents = sorted(str(p.resolve()) for p in ref_dir.glob("reference_*.pt"))
        if not ref_latents:
            ref_latents = sorted(str(p.resolve()) for p in ref_dir.glob("*.pt"))
        ref_wavs = sorted(str(p.resolve()) for p in ref_dir.glob("*.wav"))
        canonical[cid] = {
            "id": cid,
            "engine": _detect_lora_engine(small_dir),
            "lora_dir": str(small_dir.resolve()),
            "ref_latents": ref_latents or None,
            "ref_wav": (None if ref_latents else (ref_wavs[0] if ref_wavs else None)),
            "ref_embed": None,
            "ref_count": len(ref_latents) if ref_latents else len(ref_wavs),
            "is_voice_caption": False,
            "default_caption": default_captions.get(cid, ""),
            "fallback_caption": "",
        }

    producer_wav = voices_dir / "producer.wav"
    producer_embed = voices_dir / "producer.speaker.safetensors"
    canonical["producer"] = {
        "id": "producer",
        "engine": "v5",
        "lora_dir": None,
        "ref_latents": None,
        "ref_wav": str(producer_wav.resolve()) if producer_wav.is_file() else None,
        "ref_embed": str(producer_embed.resolve()) if producer_embed.is_file() else None,
        "ref_count": 1 if (producer_wav.is_file() or producer_embed.is_file()) else 0,
        "is_voice_caption": not (producer_wav.is_file() or producer_embed.is_file()),
        "default_caption": default_captions.get("producer", ""),
        "fallback_caption": "" if (producer_wav.is_file() or producer_embed.is_file()) else default_captions.get("producer", "落ち着いた成人男性の丁寧な声。"),
    }

    if voices_dir.is_dir():
        for ext, field in ((".speaker.safetensors", "ref_embed"), (".wav", "ref_wav")):
            for file in sorted(voices_dir.glob(f"*{ext}")):
                vid = file.name[: -len(ext)]
                if vid in canonical or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", vid):
                    continue
                canonical[vid] = {
                    "id": vid,
                    "engine": "v5",
                    "lora_dir": None,
                    "ref_latents": None,
                    "ref_wav": str(file.resolve()) if field == "ref_wav" else None,
                    "ref_embed": str(file.resolve()) if field == "ref_embed" else None,
                    "ref_count": 1,
                    "is_voice_caption": False,
                    "default_caption": default_captions.get(vid, ""),
                    "fallback_caption": "",
                }

    canonical["none"] = {
        "id": "none",
        "engine": "v5",
        "lora_dir": None,
        "ref_latents": None,
        "ref_wav": None,
        "ref_embed": None,
        "ref_count": 0,
        "is_voice_caption": True,
        "default_caption": "",
        "fallback_caption": "",
    }

    lookup: dict[str, dict] = {}
    for vid, entry in canonical.items():
        lookup[vid] = entry
        lookup[vid.lower()] = entry
    lookup["default"] = canonical["none"]
    for alias, cid in alias_to_id.items():
        if cid in canonical and alias not in lookup:
            lookup[alias] = canonical[cid]

    return canonical, lookup


def _http_json(url: str, method: str = "GET", payload: dict | None = None, timeout: float = 5.0) -> tuple[int, dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = UrlRequest(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8") or "{}")


def _http_bytes(url: str, payload: dict, timeout: float = 180.0) -> bytes:
    data = json.dumps(payload).encode("utf-8")
    req = UrlRequest(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(body).get("detail", body)
        except Exception:
            detail = body
        if exc.code == 400:
            raise ValueError(detail) from exc
        raise RuntimeError(f"Worker HTTP {exc.code}: {detail}") from exc


class WorkerManager:
    def __init__(
        self,
        *,
        worker_script: Path,
        v4_dir: Path,
        v5_dir: Path,
        v4_checkpoint: str,
        v5_checkpoint: str,
        hf_cache: Path,
        v4_port: int,
        v5_port: int,
    ) -> None:
        self.worker_script = worker_script
        self.hf_cache = hf_cache
        self.configs = {
            "v4": {"code_dir": v4_dir, "checkpoint": v4_checkpoint, "port": v4_port},
            "v5": {"code_dir": v5_dir, "checkpoint": v5_checkpoint, "port": v5_port},
        }
        self.procs: dict[str, subprocess.Popen] = {}
        self.active_engine: str | None = None
        self.lock = Lock()

    def _base_url(self, engine: str) -> str:
        return f"http://127.0.0.1:{self.configs[engine]['port']}"

    def _is_alive(self, engine: str) -> bool:
        proc = self.procs.get(engine)
        if proc is None or proc.poll() is not None:
            return False
        try:
            status, _ = _http_json(f"{self._base_url(engine)}/health", timeout=1.5)
            return status == 200
        except Exception:
            return False

    def _ensure_worker(self, engine: str) -> str:
        if self._is_alive(engine):
            return self._base_url(engine)

        old = self.procs.pop(engine, None)
        if old is not None and old.poll() is None:
            old.terminate()

        cfg = self.configs[engine]
        if not cfg["code_dir"].is_dir():
            raise RuntimeError(f"Missing Irodori-{engine} directory: {cfg['code_dir']}")

        cmd = [
            sys.executable,
            str(self.worker_script),
            "--engine",
            engine,
            "--code-dir",
            str(cfg["code_dir"]),
            "--checkpoint",
            str(cfg["checkpoint"]),
            "--hf-cache",
            str(self.hf_cache),
            "--port",
            str(cfg["port"]),
        ]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        log_dir = ROOT_DIR / "cache"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = open(log_dir / f"irodori-worker-{engine}.log", "ab")
        proc = subprocess.Popen(
            cmd,
            cwd=str(cfg["code_dir"]),
            stdout=log_file,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
        )
        self.procs[engine] = proc

        deadline = time.monotonic() + 30.0
        url = self._base_url(engine)
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError(f"Worker {engine} exited early with code {proc.returncode}")
            try:
                status, _ = _http_json(f"{url}/health", timeout=1.0)
                if status == 200:
                    return url
            except (URLError, OSError):
                time.sleep(0.35)
        raise RuntimeError(f"Worker {engine} healthcheck timed out after 30s")

    def synthesize(self, engine: str, payload: dict) -> bytes:
        with self.lock:
            other = "v5" if engine == "v4" else "v4"
            if self.active_engine == other and self._is_alive(other):
                try:
                    _http_json(f"{self._base_url(other)}/unload", method="POST", payload={}, timeout=10.0)
                except Exception:
                    pass
            url = self._ensure_worker(engine)
            wav = _http_bytes(f"{url}/synthesize", payload, timeout=180.0)
            self.active_engine = engine
            return wav

    def shutdown(self) -> None:
        for engine, proc in list(self.procs.items()):
            if proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
        self.procs.clear()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install-dir", type=Path, default=ROOT_DIR / "Irodori-TTS")
    parser.add_argument("--v4-dir", type=Path, default=ROOT_DIR / "Irodori-TTS-v4")
    parser.add_argument("--checkpoint", type=str, default="Aratako/Irodori-TTS-v5-Small")
    parser.add_argument("--v4-checkpoint", type=str, default="Aratako/Irodori-TTS-v4.1-Small")
    parser.add_argument("--ttsmodel-dir", type=Path, default=ROOT_DIR / "ttsmodel")
    parser.add_argument("--hf-cache", type=Path, default=ROOT_DIR / "Irodori-TTS" / ".cache" / "hf")
    parser.add_argument("--port", type=int, default=7862)
    parser.add_argument("--v4-port", type=int, default=7863)
    parser.add_argument("--v5-port", type=int, default=7864)
    args = parser.parse_args()

    install_dir = args.install_dir.resolve()
    if not install_dir.is_dir():
        parser.error(f"Missing Irodori installation: {install_dir}")

    _configure_env(args.hf_cache.resolve())

    from fastapi import FastAPI, HTTPException, Request, Response
    import gradio as gr
    import numpy as np
    from pydantic import BaseModel, Field
    import soundfile
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    import uvicorn

    model_id = os.environ.get("IRODORI_MODEL_NAME") or "irodori-tts"
    default_captions, alias_to_id = _load_character_defaults(ROOT_DIR / "config" / "characters.json")
    canonical_voices, voice_lookup = _build_voice_registry(
        args.ttsmodel_dir.resolve(),
        install_dir / "voices",
        default_captions,
        alias_to_id,
    )

    manager = WorkerManager(
        worker_script=Path(__file__).resolve().parent / "irodori-worker.py",
        v4_dir=args.v4_dir.resolve(),
        v5_dir=install_dir,
        v4_checkpoint=args.v4_checkpoint,
        v5_checkpoint=args.checkpoint,
        hf_cache=args.hf_cache.resolve(),
        v4_port=args.v4_port,
        v5_port=args.v5_port,
    )
    atexit.register(manager.shutdown)

    def synthesize_bytes(text: str, voice: str, caption: str) -> bytes:
        text = str(text or "").strip()
        if not text or len(text) > 4096:
            raise ValueError("Enter between 1 and 4096 characters of Japanese text.")
        raw_voice = str(voice or "none").strip() or "none"
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", raw_voice):
            raise ValueError("Invalid Voice ID.")

        entry = voice_lookup.get(raw_voice) or voice_lookup.get(raw_voice.lower())
        if entry is None:
            raise ValueError(f"Voice ID {raw_voice!r} was not found in ttsmodel/ or voices/.")

        clean_caption = str(caption or "").strip()
        # Strip generic character defaultCaption for trained LoRA/ref speakers since LoRAs have no caption labels.
        if (entry["lora_dir"] or entry["ref_wav"] or entry["ref_embed"]) and clean_caption == entry["default_caption"]:
            clean_caption = ""
        if not clean_caption and entry["fallback_caption"]:
            clean_caption = entry["fallback_caption"]

        return manager.synthesize(
            entry["engine"],
            {
                "text": text,
                "caption": clean_caption,
                "is_voice_caption": entry["is_voice_caption"],
                "lora_adapter": entry["lora_dir"],
                "ref_latents": entry["ref_latents"],
                "ref_wav": entry["ref_wav"],
                "ref_embed": entry["ref_embed"],
                "num_steps": 40,
                "cfg_scale_text": 3.0,
                "cfg_scale_speaker": 5.0,
            },
        )

    def synthesize_gradio(text: str, voice: str, caption: str):
        wav_bytes = synthesize_bytes(text, voice, caption)
        audio, rate = soundfile.read(io.BytesIO(wav_bytes), dtype="float32")
        if isinstance(audio, np.ndarray) and audio.ndim > 1 and audio.shape[1] == 1:
            audio = audio[:, 0]
        return rate, audio

    class StyleOptions(BaseModel):
        caption: str = Field(default="", max_length=160)

    class SpeechRequest(BaseModel):
        model: str
        input: str = Field(max_length=4096)
        voice: str = Field(max_length=128)
        response_format: str = "wav"
        irodori: StyleOptions = Field(default_factory=StyleOptions)

    app = FastAPI()
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.get("/health")
    def health():
        return {
            "status": "ok",
            "model": {"id": model_id},
            "caption": True,
            "active_engine": manager.active_engine,
            "voice_count": len(canonical_voices),
        }

    @app.get("/v1/models")
    def models():
        return {"object": "list", "data": [{"id": model_id, "object": "model"}]}

    @app.get("/v1/voices")
    def voices():
        items = [
            {
                "id": v["id"],
                "engine": v["engine"],
                "lora_dir": v["lora_dir"],
                "ref_count": v["ref_count"],
                "has_ref_wav": bool(v["ref_wav"]),
            }
            for v in canonical_voices.values()
        ]
        return {"object": "list", "data": items}

    @app.post("/v1/audio/speech")
    def speech(payload: SpeechRequest, request: Request):
        origin = request.headers.get("origin")
        if origin:
            parsed = urlparse(origin)
            if parsed.hostname not in {"127.0.0.1", "localhost"}:
                raise HTTPException(status_code=403, detail="Only local origins are allowed.")
        if payload.model != model_id or payload.response_format != "wav":
            raise HTTPException(status_code=400, detail=f"Use model {model_id} and output format wav.")
        try:
            wav_bytes = synthesize_bytes(payload.input, payload.voice, payload.irodori.caption)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        except Exception as error:
            raise HTTPException(status_code=500, detail=str(error)) from error
        return Response(wav_bytes, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    voice_choices = list(canonical_voices.keys())
    ui = gr.Interface(
        fn=synthesize_gradio,
        inputs=[
            gr.Textbox(label="Japanese Text", lines=5),
            gr.Dropdown(choices=voice_choices, value=voice_choices[0], allow_custom_value=True, label="Voice ID"),
            gr.Textbox(label="Caption / Style Prompt", lines=3, max_length=160),
        ],
        outputs=gr.Audio(label="Generated Audio", format="wav"),
        title="Irodori-TTS Dual Engine (v4.1-Small + v5-Small)",
        analytics_enabled=False,
    )
    uvicorn.run(gr.mount_gradio_app(app, ui, path="/"), host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
