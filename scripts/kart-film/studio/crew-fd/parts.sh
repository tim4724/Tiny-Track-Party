#!/bin/zsh
# parts.sh: the filmed shots and the board into parts/finish-d-game (frame = clip second * 60 + 0, race second 110.5 + frame/60) and parts/finish-d-board
S=${0:A:h}/..; O=$S/crew-fd/out/final; D=$S/parts/finish-d-game; B=$S/parts/finish-d-board; rm -rf $D $B; mkdir -p $D $B
s() { ffmpeg -v error -start_number $2 -i $O/$1/%05d.jpg -frames:v $3 -vf scale=1280:720:flags=lanczos -q:v 2 -start_number $4 $D/%05d.jpg }
s ca 0 112 0; s cb 0 104 136; s d 10 60 240
ffmpeg -v error -i $S/crew-fd/plates/tv/fd/%05d.jpg -frames:v 90 -vf scale=1280:720:flags=lanczos -q:v 2 -start_number 0 $B/%05d.jpg; ls $D $B | wc -l
