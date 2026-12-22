"""Local ASR worker. Input is length-prefixed float32 PCM, never a path or executable code."""
import base64
import itertools
import json
import os
from pathlib import Path
import sys
import tempfile

runtime, provider, model, folder, language = sys.argv[1:]
sys.path.insert(0, runtime)
import numpy as np
import kaldi_native_fbank as knf
import onnxruntime as ort

root = Path(folder)
ep = {'directml': 'DmlExecutionProvider', 'cuda': 'CUDAExecutionProvider',
      'coreml': 'CoreMLExecutionProvider'}[provider]
if provider == 'cuda' and hasattr(ort, 'preload_dlls'):
    ort.preload_dlls(directory="")
if ep not in ort.get_available_providers():
    raise RuntimeError("provider unavailable")
tmp = tempfile.TemporaryDirectory()
def session(file, accelerated=True):
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 4
    opt.log_severity_level = 3
    if accelerated and provider == 'directml':
        # ORT 1.22 DML's graph optimizer crashes on both bundled INT8 architectures.
        opt.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    opt.enable_mem_pattern = False
    opt.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opt.enable_profiling = accelerated
    opt.profile_file_prefix = os.path.join(tmp.name, 'asr')
    providers = [ep, 'CPUExecutionProvider'] if accelerated else ['CPUExecutionProvider']
    s = ort.InferenceSession(str(root / file), sess_options=opt, providers=providers)
    s.disable_fallback()
    if accelerated and ep not in s.get_providers():
        raise RuntimeError("provider rejected")
    return s

def features(fbank, samples):
    fbank.accept_waveform(16000, samples.tolist())
    fbank.input_finished()
    return np.stack([fbank.get_frame(i) for i in range(fbank.num_frames_ready)])

def sense(samples):
    opt = knf.FbankOptions()
    opt.frame_opts.dither = 0
    opt.frame_opts.window_type = 'hamming'
    opt.mel_opts.num_bins = 80
    x = features(knf.OnlineFbank(opt), samples * 32768)
    window, stride = int(meta['lfr_window_size']), int(meta['lfr_window_shift'])
    indices = np.arange(0, len(x), stride)[:, None] + np.arange(window) - window // 2
    x = x[indices.clip(0, len(x)-1)].reshape(len(indices), -1)
    x = (x + mean) * inv
    args = [x[None], np.array([len(x)], np.int32), np.array([int(meta['lang_auto'])], np.int32),
            np.array([int(meta['with_itn'])], np.int32)]
    logits = encoder.run(None, dict(zip(names, args)))[0]
    ids = logits[0].argmax(-1)[4:]
    return ''.join(tokens[i] for i, _ in itertools.groupby(ids) if i and not tokens[i].startswith('<|')).replace('▁', ' ').strip()

def whisper(samples):
    opt = knf.WhisperFeatureOptions()
    opt.dim = int(meta['n_mels'])
    x = features(knf.OnlineWhisperFbank(opt), samples)
    x = np.log10(np.maximum(x, 1e-10))
    x = (np.maximum(x, x.max()-8) + 4) / 4
    x = np.pad(x, ((0, min(1000, 3000-len(x))), (0, 0)))
    cross = encoder.run(None, {names[0]: x.T[None].copy()})
    shape = (int(meta['n_text_layer']), 1, int(meta['n_text_ctx']), int(meta['n_text_state']))
    cache = [np.zeros(shape, np.float32)] * 2
    langs = dict(zip(meta['all_language_codes'].split(','), meta['all_language_tokens'].split(',')))
    prompt = [int(meta['sot']), int(langs[language]), int(meta['transcribe']), int(meta['no_timestamps'])]
    eot = int(meta['eot'])
    blocked = list(map(int, meta['non_speech_tokens'].strip(',').split(',')))
    offset = 0
    text = bytearray()
    for _ in range(shape[2] // 2):
        args = [np.array([prompt], np.int64), *cache, *cross, np.array([offset], np.int64)]
        logits, *cache = decoder.run(None, dict(zip(dec_names, args)))
        scores = logits[0, -1]
        scores[eot+1:] = -np.inf
        scores[blocked] = -np.inf
        if not offset:
            scores[[int(meta['blank_id']), eot]] = -np.inf
        choice = int(scores.argmax())
        if choice == eot:
            break
        text.extend(base64.b64decode(tokens[choice]))
        offset += len(prompt)
        prompt = [choice]
    return text.decode('utf8', errors='replace').strip()

if model == 'sensevoice':
    encoder = session('model.int8.onnx')
    tokenfile = 'tokens.txt'
    decode = sense
else:
    prefix = model.removeprefix('whisper-')
    encoder = session(prefix + '-encoder.int8.onnx')
    decoder = session(prefix + '-decoder.int8.onnx', False)
    dec_names = [i.name for i in decoder.get_inputs()]
    tokenfile = prefix + '-tokens.txt'
    decode = whisper
names = [i.name for i in encoder.get_inputs()]
meta = encoder.get_modelmeta().custom_metadata_map
if model == 'sensevoice':
    mean = np.fromstring(meta['neg_mean'], dtype=np.float32, sep=',')
    inv = np.fromstring(meta['inv_stddev'], dtype=np.float32, sep=',')
tokens = {}
for line in (root / tokenfile).read_text(encoding='utf8').splitlines():
    if ' ' in line:
        token, index = line.rsplit(' ', 1)
        tokens[int(index)] = token
verified = False
while True:
    header = sys.stdin.buffer.read(4)
    if not header:
        break
    size = int.from_bytes(header, 'little')
    if not 0 < size <= 16000 * 30 * 4:
        raise ValueError('invalid audio length')
    samples = np.frombuffer(sys.stdin.buffer.read(size), dtype='<f4')
    text = decode(samples)
    if not verified:
        profile = Path(encoder.end_profiling())
        events = json.loads(profile.read_bytes())
        count = sum(e.get('args', {}).get('provider') == ep for e in events)
        profile.unlink()
        if not count:
            raise RuntimeError('no hardware nodes')
        verified = True
    print(json.dumps(dict(text=text, provider=provider, nodes=count)), flush=True)
