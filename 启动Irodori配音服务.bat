@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "HF_HOME=%~dp0Irodori-TTS\.cache\hf"
set "TORCH_HOME=%~dp0Irodori-TTS\.cache\torch"
set "GRADIO_TEMP_DIR=%~dp0Irodori-TTS\.cache\gradio"
set "TMP=%~dp0Irodori-TTS\.cache\tmp"
set "TEMP=%~dp0Irodori-TTS\.cache\tmp"
set "GRADIO_ANALYTICS_ENABLED=False"
set "NO_PROXY=localhost,127.0.0.1,::1"

if not exist "%HF_HOME%" mkdir "%HF_HOME%"
if not exist "%TORCH_HOME%" mkdir "%TORCH_HOME%"
if not exist "%GRADIO_TEMP_DIR%" mkdir "%GRADIO_TEMP_DIR%"
if not exist "%TEMP%" mkdir "%TEMP%"

echo [Irodori-TTS] Starting unified Studio TTS server at http://127.0.0.1:7862 ...
"%~dp0Irodori-TTS\.venv\Scripts\python.exe" "%~dp0tools\irodori-caption-server.py" --port 7862 %*
pause
