"""出版日の形をそろえる

出版日は、日や月がわからない本もあるので、年・年月・年月日のどれかで持つ。
保存する形は YYYY・YYYY-MM・YYYY-MM-DD の3つにそろえる（docs/db-design.md）。
この形なら、文字列のまま並べても日付の順になる
"""

import re
import unicodedata
from datetime import date

# 区切りあり（2024-5-10、2024/05/10、2024.5）
_SEPARATED = re.compile(r"(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?")
# 漢字（2024年5月10日、2024年5月、2024年）
_KANJI = re.compile(r"(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?")
# 区切りなし（20240510、202405）。openBD の pubdate の形
_COMPACT = re.compile(r"(\d{4})(\d{2})(\d{2})?")


def normalize_published_date(value: str) -> str:
    """出版日を YYYY・YYYY-MM・YYYY-MM-DD のどれかにする。

    全角の数字、区切りの - / .、「年月日」を受け付ける。
    読めない形や、ありえない日付（2024-13、2023-02-29 など）は ValueError
    """
    text = unicodedata.normalize("NFKC", value).strip()
    for pattern in (_SEPARATED, _KANJI, _COMPACT):
        match = pattern.fullmatch(text)
        if match is not None:
            break
    else:
        raise ValueError(f"出版日として読めない形です: {value!r}")

    year_text, month_text, day_text = match.groups()
    year = int(year_text)
    month = 1 if month_text is None else int(month_text)
    day = 1 if day_text is None else int(day_text)
    # 年・月・日がありうる値かを確かめる（0年、13月、2月30日などは ValueError）
    date(year, month, day)

    if month_text is None:
        return f"{year:04d}"
    if day_text is None:
        return f"{year:04d}-{month:02d}"
    return f"{year:04d}-{month:02d}-{day:02d}"
