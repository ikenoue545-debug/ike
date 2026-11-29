"""narration.json の各場面を、Open JTalk（この PC の中だけで動く日本語の音声合成）で wav にする。外部のサーバーは使わない。
   pip install pyopenjtalk-plus  →  python tts_openjtalk.py <出力フォルダ>
"""
import json, os, sys, wave
import numpy as np
import pyopenjtalk

here = os.path.dirname(os.path.abspath(__file__))
out = sys.argv[1] if len(sys.argv) > 1 else 'audio'
os.makedirs(out, exist_ok=True)
dur = {}
for it in json.load(open(os.path.join(here, 'narration.json'), encoding='utf-8')):
    x, sr = pyopenjtalk.tts(it['text'], speed=1.05)
    x = np.clip(x / max(1.0, np.abs(x).max()) * 30000, -32768, 32767).astype(np.int16)
    with wave.open(os.path.join(out, it['id'] + '.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(x.tobytes())
    dur[it['id']] = round(len(x) / sr, 2)
    print(it['id'], dur[it['id']])
json.dump(dur, open(os.path.join(out, 'durations.json'), 'w'), indent=1)
