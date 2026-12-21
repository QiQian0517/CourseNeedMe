#!/usr/bin/env bash
# Build the standalone, audio-only FFmpeg executable from unmodified LGPL sources.
set -euo pipefail
dest="$PWD/decoder"
mkdir -p "$dest"
tmp=$(mktemp -d)
cd "$tmp"
commit=b591b1fc0f69af869a2462963b96ef8aeeb456b6
curl -fsSL --retry 4 "https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/$commit" -o ffmpeg-8.1.4-source.tar.gz
tar -xzf ffmpeg-8.1.4-source.tar.gz
cd "FFmpeg-$commit"
extra=()
exe=ffmpeg
if [[ "$1" == win-x64 ]]; then
  extra+=(--enable-cross-compile --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32- --extra-ldflags=-static)
  exe=ffmpeg.exe
fi
./configure "${extra[@]}" --disable-autodetect --disable-network --disable-doc --disable-debug \
  --disable-x86asm --disable-everything --disable-ffplay --disable-ffprobe --disable-avdevice \
  --enable-ffmpeg --enable-static --disable-shared --enable-small --enable-protocol=file,pipe \
  --enable-demuxer=mov,mpegts,matroska,mp3,aac,wav,ogg,flac,avi,flv,asf,mpegps,ac3,eac3,amr,pcm_s16le \
  --enable-decoder=aac,aac_latm,mp3,mp3float,mp2,ac3,eac3,alac,flac,opus,vorbis,wmav1,wmav2,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw,amrnb,amrwb \
  --enable-parser=aac,aac_latm,mpegaudio,ac3,flac,opus,vorbis,h264,hevc,mpegvideo \
  --enable-encoder=pcm_s16le --enable-muxer=pcm_s16le --enable-filter=aresample,aformat,anull,atrim \
  --disable-gpl --disable-nonfree
make -j4 "$exe"
cp "$exe" COPYING.LGPLv2.1 "$dest/"
if [[ "$1" == linux-x64 ]]; then cp ../ffmpeg-8.1.4-source.tar.gz "$dest/"; fi
