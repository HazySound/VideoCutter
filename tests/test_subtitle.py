from core.subtitle import SubtitleStyle, SubtitleTrack, to_ass, to_srt


def test_track_roundtrip_and_base_priority():
    t = SubtitleTrack(style=SubtitleStyle(font_size=40))
    c = t.add(1000, 2000, "안녕")
    c.box_style = {"font_size": 20}
    c.spans = [{"text": "안", "style": {"color": "#FF0000"}}, {"text": "녕", "style": None}]
    t2 = SubtitleTrack.from_dict(t.to_dict())
    assert t2.style.font_size == 40
    assert t2.base_for(t2.cues[0])["font_size"] == 20
    assert t2.cues[0].runs() == [("안", {"color": "#FF0000"}), ("녕", None)]
    assert SubtitleStyle.from_dict({"font_size": 12, "bogus": 1}).font_size == 12


def test_to_ass_positions_styles_and_times():
    t = SubtitleTrack(style=SubtitleStyle(font_size=36, box=True, box_opacity=50))
    a = t.add(61_500, 62_000, "둘째\n줄")
    b = t.add(1_000, 2_000, "첫")
    b.x, b.y = 0.5, 0.9
    b.box_style = SubtitleStyle(font_size=18, font_family="Batang", box=False,
                                outline_width=2).to_dict()
    ass = to_ass(t, 1920, 1080)
    assert "PlayResX: 1920" in ass and "PlayResY: 1080" in ass
    assert "Style: Default,Pretendard,48," in ass  # 36pt * 96/72
    assert ",3,6,0,2," in ass  # BorderStyle 3 (box) with BOX_PAD 6
    assert "Style: Cue0,Batang,24," in ass and ",1,2,0,2," in ass
    lines = [l for l in ass.splitlines() if l.startswith("Dialogue:")]
    assert lines[0].startswith("Dialogue: 0,0:00:01.00,0:00:02.00,Cue0,")
    assert "{\\an5\\pos(960,972)}" in lines[0]
    assert lines[1].startswith("Dialogue: 0,0:01:01.50,0:01:02.00,Default,")
    assert "둘째\\N줄" in lines[1]


def test_to_srt():
    t = SubtitleTrack()
    t.add(1_500, 2_250, "b")
    t.add(0, 1_000, "a")
    assert to_srt(t) == "1\n00:00:00,000 --> 00:00:01,000\na\n\n2\n00:00:01,500 --> 00:00:02,250\nb\n"
