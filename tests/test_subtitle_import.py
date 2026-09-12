from core.subtitle_import import parse_subtitle_file

SRT = """1
00:00:01,000 --> 00:00:02,500
첫 줄
둘째 줄

2
00:00:00,200 --> 00:00:00,900
<i>앞</i>

3
00:00:05,000 --> 00:00:04,000
거꾸로(버려짐)
"""


def test_srt_cp949_fallback_and_sorting(tmp_path):
    p = tmp_path / "k.srt"
    p.write_bytes(SRT.encode("cp949"))
    cues = parse_subtitle_file(str(p))
    assert [(s, e) for s, e, _ in cues] == [(200, 900), (1000, 2500)]
    assert cues[1][2] == "첫 줄\n둘째 줄"
    assert "앞" in cues[0][2] and "<i>" not in cues[0][2]


def test_unknown_extension_sniffs(tmp_path):
    p = tmp_path / "x.txt"
    p.write_text(SRT, encoding="utf-8")
    assert len(parse_subtitle_file(str(p))) == 2
