"""One offline inference per process. The parent owns the temporary PCM file."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import wave


def _offline(event, args):
    if event in {"socket.connect", "socket.sendto", "socket.getaddrinfo", "socket.gethostbyname"}:
        raise PermissionError("Offline ASR")


def recognize(wav_path, language):
    # Use upstream's Transformers backend directly. Forced alignment and its
    # Japanese tokenizer are optional and not needed for plain transcripts.
    root = Path(__file__).resolve().parents[4]
    sys.path.insert(0, str(root / ".cache/asr/lib/qwen_asr"))
    import numpy as np
    import torch
    from core.transformers_backend import Qwen3ASRForConditionalGeneration, Qwen3ASRProcessor
    from inference.utils import parse_asr_output, split_audio_into_chunks

    with wave.open(str(wav_path), "rb") as audio:
        if (audio.getframerate(), audio.getsampwidth(), audio.getnchannels()) != (16000, 2, 1):
            raise ValueError("Invalid PCM")
        wav = np.frombuffer(audio.readframes(audio.getnframes()), dtype="<i2").astype(np.float32) / 32768
    if not wav.size or not np.any(wav):
        return {"error": "empty"}
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda" and torch.cuda.mem_get_info()[0] < 5500 * 1024**2:
        return {"error": "memory"}
    model_dir = Path(os.environ["PRISM_ASR_MODEL"])
    model = Qwen3ASRForConditionalGeneration.from_pretrained(
        model_dir, dtype=torch.bfloat16 if device == "cuda" else torch.float32,
        local_files_only=True, use_safetensors=True,
    ).to(device).eval()
    processor = Qwen3ASRProcessor.from_pretrained(
        model_dir, local_files_only=True, fix_mistral_regex=True,
    )
    messages = [
        {"role": "system", "content": ""},
        {"role": "user", "content": [{"type": "audio", "audio": ""}]},
    ]
    prompt = processor.apply_chat_template(messages, add_generation_prompt=True, tokenize=False)
    if language:
        prompt += f"language {language}<asr_text>"

    parts, detected = [], None
    with torch.inference_mode():
        for samples, _ in split_audio_into_chunks(wav, 16000, max_chunk_sec=45):
            inputs = processor(text=[prompt], audio=[samples], return_tensors="pt", padding=True)
            inputs = inputs.to(model.device).to(model.dtype)
            output = model.generate(**inputs, max_new_tokens=1024)
            text = processor.batch_decode(
                output.sequences[:, inputs["input_ids"].shape[1]:], skip_special_tokens=True,
                clean_up_tokenization_spaces=False,
            )[0]
            spoken, transcript = parse_asr_output(text, user_language=language or None)
            if transcript.strip():
                detected = detected or spoken
                parts.append(transcript.strip())
    return {"language": detected or language, "transcript": "\n".join(parts)} if parts else {"error": "empty"}


if __name__ == "__main__":
    sys.addaudithook(_offline)
    try:
        result = recognize(sys.argv[1], sys.argv[2])
    except MemoryError:
        result = {"error": "memory"}
    except Exception as exc:
        result = {"error": "memory" if type(exc).__name__ == "OutOfMemoryError" else "inference"}
    print(json.dumps(result, ensure_ascii=False))
