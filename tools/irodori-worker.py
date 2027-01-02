"""Persistent single-engine HTTP worker for Irodori-TTS v4 or v5."""

from __future__ import annotations

import argparse
import gc
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import socket
import sys
from threading import Lock
import traceback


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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=("v4", "v5"), required=True)
    parser.add_argument("--code-dir", type=Path, required=True)
    parser.add_argument("--checkpoint", type=str, required=True)
    parser.add_argument("--hf-cache", type=Path, required=True)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()

    code_dir = args.code_dir.resolve()
    if not code_dir.is_dir():
        parser.error(f"Missing Irodori code directory: {code_dir}")

    _configure_env(args.hf_cache.resolve())
    sys.path.insert(0, str(code_dir))

    from huggingface_hub import snapshot_download
    import soundfile
    import torch
    from irodori_tts.inference_runtime import (
        RuntimeKey,
        SamplingRequest,
        clear_cached_runtime,
        default_runtime_device,
        download_hf_checkpoint,
        get_cached_runtime,
    )

    def resolve_checkpoint(source: str) -> str:
        candidate = Path(source)
        if candidate.is_file():
            return str(candidate.resolve())
        try:
            snap = Path(
                snapshot_download(
                    repo_id=source,
                    allow_patterns=["model.safetensors", "tokenizer/*"],
                    local_files_only=True,
                )
            )
            ckpt = snap / "model.safetensors"
            if ckpt.is_file():
                return str(ckpt)
        except Exception:
            pass
        return str(download_hf_checkpoint(source))

    device = default_runtime_device()
    if device == "cuda":
        if args.engine == "v4":
            model_precision, codec_precision = "bf16", "fp32"
        else:
            model_precision, codec_precision = "fp16", "fp16"
    else:
        model_precision, codec_precision = "fp32", "fp32"

    resolved_ckpt = resolve_checkpoint(args.checkpoint)
    runtime_key = RuntimeKey(
        checkpoint=resolved_ckpt,
        model_device=device,
        model_precision=model_precision,
        codec_device=device,
        codec_precision=codec_precision,
    )

    state_lock = Lock()
    state = {"loaded": False}

    def synthesize_wav(payload: dict) -> bytes:
        text = str(payload.get("text") or "").strip()
        if not text or len(text) > 4096:
            raise ValueError("Enter between 1 and 4096 characters of Japanese text.")

        caption = str(payload.get("caption") or "").strip() or None
        is_voice_caption = bool(payload.get("is_voice_caption", False))
        lora_adapter = str(payload.get("lora_adapter") or "").strip() or None
        ref_latents = payload.get("ref_latents") or None
        ref_wav = str(payload.get("ref_wav") or "").strip() or None
        ref_embed = str(payload.get("ref_embed") or "").strip() or None
        num_steps = int(payload.get("num_steps") or 40)
        cfg_scale_text = float(payload.get("cfg_scale_text") or 3.0)
        cfg_scale_speaker = float(payload.get("cfg_scale_speaker") or 5.0)
        seed = payload.get("seed")
        if seed is not None:
            seed = int(seed)

        has_ref = bool(ref_latents or ref_wav or ref_embed)

        if args.engine == "v4":
            req = SamplingRequest(
                text=text,
                caption=caption,
                max_caption_len=(64 if caption else None),
                lora_adapter=lora_adapter,
                ref_latents=ref_latents,
                ref_wav=ref_wav,
                ref_embed=ref_embed,
                no_ref=(not has_ref),
                num_steps=num_steps,
                cfg_scale_text=cfg_scale_text,
                cfg_scale_speaker=cfg_scale_speaker,
                t_schedule_mode="linear",
                seed=seed,
            )
        else:
            req = SamplingRequest(
                text=text,
                voice_caption=(caption if (caption and is_voice_caption and not has_ref) else None),
                style_caption=(caption if (caption and (not is_voice_caption or has_ref)) else None),
                max_voice_len=(64 if (caption and is_voice_caption and not has_ref) else None),
                max_style_len=(64 if (caption and (not is_voice_caption or has_ref)) else None),
                lora_adapter=lora_adapter,
                ref_latents=ref_latents,
                ref_wav=ref_wav,
                ref_embed=ref_embed,
                num_steps=num_steps,
                cfg_scale_text=cfg_scale_text,
                cfg_scale_speaker=cfg_scale_speaker,
                t_schedule_mode="linear",
                seed=seed,
            )

        with state_lock:
            runtime, _ = get_cached_runtime(runtime_key)
            state["loaded"] = True
            result = runtime.synthesize(req)
            audio = result.audios[0].detach().float().cpu().numpy().T

        buf = io.BytesIO()
        soundfile.write(buf, audio, result.sample_rate, format="WAV", subtype="PCM_16")
        return buf.getvalue()

    def unload_runtime() -> None:
        with state_lock:
            clear_cached_runtime()
            state["loaded"] = False
            gc.collect()
            if torch.cuda.is_available():
                torch.cuda.empty_cache()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *msg_args) -> None:
            return

        def _send_json(self, status: int, data: dict) -> None:
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            if self.path == "/health":
                self._send_json(200, {
                    "status": "ok",
                    "engine": args.engine,
                    "device": device,
                    "model_precision": model_precision,
                    "codec_precision": codec_precision,
                    "loaded": state["loaded"],
                })
                return
            self._send_json(404, {"detail": "Not found"})

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or "0")
            body_bytes = self.rfile.read(length) if length > 0 else b"{}"
            try:
                payload = json.loads(body_bytes.decode("utf-8") or "{}")
            except json.JSONDecodeError as exc:
                self._send_json(400, {"detail": f"Invalid JSON: {exc}"})
                return

            if self.path == "/unload":
                try:
                    unload_runtime()
                    self._send_json(200, {"ok": True, "loaded": False})
                except Exception as exc:
                    traceback.print_exc()
                    self._send_json(500, {"detail": str(exc)})
                return

            if self.path == "/synthesize":
                try:
                    wav = synthesize_wav(payload)
                except ValueError as exc:
                    self._send_json(400, {"detail": str(exc)})
                    return
                except Exception as exc:
                    traceback.print_exc()
                    self._send_json(500, {"detail": str(exc)})
                    return
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(wav)
                return

            self._send_json(404, {"detail": "Not found"})

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"[irodori-worker:{args.engine}] listening on http://{args.host}:{args.port} ({device}, {model_precision}/{codec_precision})", flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
