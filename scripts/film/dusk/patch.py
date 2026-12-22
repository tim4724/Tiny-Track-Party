# Turns a copy of native/ into the FILM ENGINE. globalThis.__dusk (0/1) = golden hour on Tidepool, globalThis.__fx: 0 game look,
# 1 no blast ball, no ring, no flame cone (clean plate for the finish), 2 matte: the ball and the flame solid, no ring.
import re,shutil,subprocess,os
D='scripts/film/dusk/native/'
subprocess.run(['rsync','-a','--delete','--exclude','build','native/',D],check=True)
def sub(f,*prs):
    s=open(D+f).read()
    for a,b in prs:
        assert s.count(a)>=1,(f,a); s=s.replace(a,b)
    open(D+f,'w').write(s)
R='renderer/src/'
sub(R+'TtpRendererImpl.h',('const float3 kToSun = normalize(float3{ 2.0f, 12.0f, 1.5f });',
 'inline int filmFlag(int fx){return fx?EM_ASM_INT({return globalThis.__fx|0}):EM_ASM_INT({return globalThis.__dusk|0});}\ninline float3 toSun(){static const float3 s=normalize(filmFlag(0)?float3{ -0.90f, 0.47f, 0.43f }:float3{ 2.0f, 12.0f, 1.5f });return s;}\n#define kToSun toSun()'),
 ('constexpr int SKY_DOME_RINGS = 48, SKY_DOME_SEGS = 32;','constexpr int SKY_DOME_RINGS = 96, SKY_DOME_SEGS = 128;'),
 ('#pragma once','#pragma once\n#include <emscripten.h>'))
sub(R+'TtpRendererTrack.cpp',('                    if (cloudUVs) mSkyDome.uvs','''                    if (filmFlag(0)) {   // the sun itself and the warm air round it
                        const float g = std::max(0.0f, dot(float3{ ce * x, t, ce * z }, kToSun));
                        const float ang = std::acos(std::min(1.0f, g));
                        const float wide = std::pow(g, 4.0f) * 0.60f, near_ = std::exp(-ang * 5.5f) * 0.95f, disc = 1.0f - smooth01((ang - 0.058f) / 0.008f);
                        float3 q = mix(c, float3{ 1.0f, 0.52f, 0.19f }, wide);
                        q = mix(q, float3{ 1.0f, 0.80f, 0.42f }, near_);
                        q = mix(q, float3{ 1.0f, 0.97f, 0.84f }, disc);
                        tint = packShown(q, 1.0f);
                    }
                    if (cloudUVs) mSkyDome.uvs'''))
s=open(D+R+'TtpRendererTrack.cpp').read(); i=s.index('const float3 top = skyLinear(tb.sky[0]), hor = skyLinear(tb.sky[1]),',s.rindex('mSkyInset = std::cos((float) M_PI / S)'))
a,b=s[:i],s[i:]
for x,y in [('const float el = ((float) r / R - 0.5f) * (float) M_PI;   // nadir .. zenith','const bool dusk = filmFlag(0);\n                const float el = dusk ? (float) M_PI * (0.5f - std::pow(1.0f - (float) r / R, 2.0f)) : ((float) r / R - 0.5f) * (float) M_PI;'),
            ('const float t = std::sin(el), ce = std::cos(el);','const float t0 = std::sin(el), ce0 = std::cos(el); float t = t0, ce = ce0;'),
            ('const float3 c = t >= 0','float3 c = t >= 0'),
            ('const float x = std::cos(az), z = std::sin(az);','float x = std::cos(az), z = std::sin(az);\n                    if (dusk) { const float3 S1 = normalize(cross(float3{ 0, 1, 0 }, kToSun)), S2 = cross(kToSun, S1);\n                        const float3 w = kToSun * t0 + (S1 * z + S2 * x) * ce0; t = w.y; ce = std::sqrt(std::max(1e-9f, 1 - t * t)); x = w.x / ce; z = w.z / ce;\n                        const float3 hz = mix(hor, float3{ 0.27f, 0.34f, 0.62f }, 0.9f * smooth01(0.62f - 0.5f * (x * sunFlat.x + z * sunFlat.z)));\n                        c = t >= 0 ? mix(hz, top, std::pow(t, tb.skyCurve)) : mix(hz, low, std::min(1.0f, -t * 3.0f)); }')]:
    assert x in b,x; b=b.replace(x,y,1)
open(D+R+'TtpRendererTrack.cpp','w').write(a+b)
sub(R+'TtpRendererFrame.cpp',
 ('                setMeshInScene(mRocketFlames[j], true);','                setMeshInScene(mRocketFlames[j], filmFlag(1) != 1);'),
 ('            traces[j] = { rocket.id, rocket.age, emitAt, p, forward, nozzle };','            traces[j] = { rocket.id, rocket.age, emitAt, p, forward, nozzle };\n            EM_ASM({((globalThis.__rk||(globalThis.__rk={}))[$0]=[[$1,$2,$3],[$4,$5,$6],$7]);}, rocket.id, nozzle.x, nozzle.y, nozzle.z, forward.x, forward.y, forward.z, rocket.age);'),
 ('            setMeshInScene(mBurstMeshes[bi], true);','            EM_ASM({(globalThis.__blast=[$0,$1,$2,$3]);}, b.ball.x, b.ball.y, b.ball.z, b.t);\n            setMeshInScene(mBurstMeshes[bi], filmFlag(1) == 0);'),
 ('            const bool ballUp = b.t < FLASH;','            const bool ballUp = b.t < FLASH && filmFlag(1) != 1;'),
 ('                    const float a = tf < 0.25f ? 1.0f','                    const float a = tf < 0.25f || filmFlag(1) == 2 ? 1.0f'))
s=open(D+'libttp-runtime/ttp/theme.cc').read()
s=s.replace('void lowTideReef(Theme& t) {','''void lowTideReef(Theme& t) {
  if (EM_ASM_INT({return globalThis.__dusk|0})) {
    t.sky[0] = 0x1c4aa8; t.sky[1] = 0xffc596; t.sky[2] = 0xffd2a4; t.skyCurve = 0.40f;
    t.fog = 0xf4b892;
    t.hemi = { 0xb4b2ee, 0xd09a78, 1.4f };
    t.key = { 0xffb468, 6.8f };
    t.clouds = { 11, 0.92f, 1.7f, 0.30f, 0xffc4b0 };
    t.water.shallow = 0x54a9b5; t.water.deep = 0x3a5a98; t.water.foam = 0xffe3c8;
    t.carShadowOpacity = 0.75f;
    t.road.kerbHighlights = true;
  }''',1)
s='#include <emscripten.h>\n'+s
open(D+'libttp-runtime/ttp/theme.cc','w').write(s)
