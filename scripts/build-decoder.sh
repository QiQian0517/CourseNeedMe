#!/usr/bin/env bash
# Build the standalone, clip-capable FFmpeg executable from unmodified LGPL sources.
set -euo pipefail
dest="$PWD/decoder"
mkdir -p "$dest"
tmp=$(mktemp -d)
cd "$tmp"
commit=b591b1fc0f69af869a2462963b96ef8aeeb456b6
curl -fsSL --retry 4 "https://codeload.github.com/FFmpeg/FFmpeg/tar.gz/$commit" -o ffmpeg-8.1.4-source.tar.gz
tar -xzf ffmpeg-8.1.4-source.tar.gz
cd "FFmpeg-$commit"
extra=(--disable-doc)
exe=ffmpeg
if [[ "$1" == win-x64 ]]; then
  extra+=(--enable-cross-compile --target-os=mingw32 --arch=x86_64 --cross-prefix=x86_64-w64-mingw32- --extra-ldflags=-static)
  exe=ffmpeg.exe
fi
./configure "${extra[@]}" --disable-autodetect --disable-network --disable-debug \
  --disable-x86asm --disable-everything --disable-ffplay --disable-ffprobe --disable-avdevice \
  --enable-ffmpeg --enable-static --disable-shared --enable-small --enable-protocol=file,pipe \
  --enable-demuxer=rawvideo,mov,mpegts,matroska,mp3,aac,wav,ogg,flac,avi,flv,asf,mpegps,ac3,eac3,amr,pcm_s16le \
  --enable-decoder=rawvideo,h264,hevc,vp8,vp9,mpeg4,mpeg2video,mjpeg,aac,aac_latm,mp3,mp3float,mp2,ac3,eac3,alac,flac,opus,vorbis,wmav1,wmav2,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw,amrnb,amrwb \
  --enable-parser=aac,aac_latm,mpegaudio,ac3,flac,opus,vorbis,h264,hevc,mpegvideo \
  --enable-encoder=mpeg4,aac,pcm_s16le --enable-muxer=mp4,ipod,wav,pcm_s16le --enable-filter=aresample,aformat,anull,atrim,scale,pad,format,fps,trim,null,transpose,hflip,vflip,setsar \
  --disable-gpl --disable-nonfree
make -j4 "$exe"
cp "$exe" COPYING.LGPLv2.1 "$dest/"
if [[ "$1" == linux-x64 ]]; then cp ../ffmpeg-8.1.4-source.tar.gz "$dest/"; fi
