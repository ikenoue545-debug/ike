"""録画（webm）と場面ごとのナレーション（wav）を1本の mp4 にまとめる。ffmpeg が必要。
   python mux.py <録画のフォルダ（scenes.json と *.webm）> <音声のフォルダ（<id>.wav）> <出力.mp4>
"""
import glob, json, os, subprocess, sys

out_dir, audio_dir, dest = sys.argv[1:4]
sc = json.load(open(os.path.join(out_dir, 'scenes.json'), encoding='utf-8'))
video = max(glob.glob(os.path.join(out_dir, '*.webm')), key=os.path.getsize)
inputs, filters, labels = ['-i', video], [], []
for k, s in enumerate(sc['scenes'], 1):
    wav = os.path.join(audio_dir, s['id'] + '.wav')
    if not os.path.exists(wav):
        continue
    inputs += ['-i', wav]
    ms = int(s['start'] * 1000) + 300
    filters.append(f'[{len(labels) + 1}:a]aresample=48000,adelay={ms}|{ms}[a{k}]')
    labels.append(f'[a{k}]')
filters.append(''.join(labels) + f'amix=inputs={len(labels)}:normalize=0[aout]')
subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *inputs, '-filter_complex', ';'.join(filters), '-map', '0:v', '-map', '[aout]',
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '22', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', dest], check=True)
print('OK', dest)
