#!/usr/bin/env python3
"""Generates launcher icons + web logo from the Cyber Hayat badge (web/img/ch-logo.png)."""
import os
from PIL import Image, ImageDraw
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__))); RES=ROOT+'/android/res'; S=1024
logo=Image.open(ROOT+'/web/img/ch-logo.png').convert('RGBA')
def sv(i,p,s): os.makedirs(os.path.dirname(p),exist_ok=True); i.resize((s,s),Image.LANCZOS).save(p,optimize=True)
bg=Image.new('RGBA',(S,S),(17,17,17,255)); leg=bg.copy(); b=logo.resize((int(S*.94),)*2,Image.LANCZOS); leg.alpha_composite(b,((S-b.width)//2,)*2)
m=Image.new('L',(S,S),0); ImageDraw.Draw(m).rounded_rectangle((0,0,S-1,S-1),230,fill=255); leg.putalpha(m)
for d,px in (("mdpi",48),("hdpi",72),("xhdpi",96),("xxhdpi",144),("xxxhdpi",192)): sv(leg,f"{RES}/mipmap-{d}/ic_launcher.png",px)
fg=Image.new('RGBA',(S,S),(0,0,0,0)); s=logo.resize((int(S*.62),)*2,Image.LANCZOS); fg.alpha_composite(s,((S-s.width)//2,)*2)
sv(fg,RES+'/drawable/ic_launcher_foreground.png',432); sv(bg,RES+'/drawable/ic_launcher_background.png',432)
sv(logo,ROOT+'/web/img/logo-512.png',512); sv(logo,ROOT+'/web/img/logo-192.png',192); print('icons ok')
