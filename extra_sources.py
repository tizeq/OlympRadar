"""Official MLH season calendar and NLnet's dated open public call."""
import datetime as dt
from html import unescape
from html.parser import HTMLParser
import json
import re
from urllib.parse import urlencode, urljoin, urlsplit


class MlhPage(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.parts = []
        self.capture = False
        self.feed(html)
        self.close()
        self.props = json.loads(''.join(self.parts))['props']

    def handle_starttag(self, tag, attrs):
        if tag == 'script':
            attributes = dict(attrs)
            self.capture = attributes.get('type') == 'application/json' and attributes.get('data-page') == 'app'

    def handle_data(self, value):
        if self.capture:
            self.parts.append(value)

    def handle_endtag(self, tag):
        if tag == 'script':
            self.capture = False


def mlh(getter):
    home = 'https://www.mlh.com/'
    navigation = MlhPage(getter(home)).props['navigation']['primary']
    seasons = [urljoin(home, child['href']) for group in navigation for child in group.get('children', [])
               if re.fullmatch(r'\d{4} Hackathon Season', child.get('name', ''))]
    season = next((url for url in seasons if re.fullmatch(r'https://www\.mlh\.com/seasons/\d{4}/events/?', url)), None)
    if not season:
        raise ValueError('MLH season link missing')
    items = MlhPage(getter(season.rstrip('/') + '/')).props['upcomingEvents']
    for item in items:
        path = item.get('url') or ''
        if not item.get('name') or not re.fullmatch(r'/events/[a-zA-Z0-9_-]+(?:/prizes)?/?', path):
            continue
        if item.get('status') in ('cancelled', 'ended'):
            continue
        yield {'title': item['name'], 'url': urljoin(home, path), 'source': 'MLH',
               'category': 'hackathon', 'start': item.get('startsAt'), 'end': item.get('endsAt'),
               'country': (item.get('venueAddress') or {}).get('country'),
               'format': {'physical': 'onsite', 'digital': 'online', 'hybrid': 'hybrid'}.get(item.get('formatType')),
               'description': item.get('location')}


class GrantForm(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.heading = None
        self.headings = []
        self.entity = False
        self.individuals = False
        self.links = []
        self.text = []
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == 'h2':
            self.heading = []
        if tag == 'select':
            self.entity = attributes.get('name') == 'entity'
        if self.entity and tag == 'option' and attributes.get('value') == 'Individual':
            self.individuals = True
        if tag == 'a':
            self.links.append(attributes.get('href', ''))

    def handle_endtag(self, tag):
        if tag == 'h2' and self.heading is not None:
            self.headings.append(''.join(self.heading).strip())
            self.heading = None
        if tag == 'select':
            self.entity = False

    def handle_data(self, value):
        if self.heading is not None:
            self.heading.append(value)
        self.text.append(value)


def nlnet(getter):
    form_url = 'https://nlnet.nl/propose/'
    form = GrantForm(getter(form_url))
    if not form.individuals:
        return
    announcement = next((urljoin(form_url, href) for href in form.links
                         if re.fullmatch(r'/news/\d{4}/\d{8}-call\.html', href)), None)
    if not announcement:
        raise ValueError('NLnet dated call announcement missing')
    pattern = r'Next deadline:\s*([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{4})\s+(\d{1,2}:\d{2})\s+(CET|CEST)\b'
    deadline = next((m for heading in form.headings if (m := re.match(pattern, heading))), None)
    if not deadline:
        raise ValueError('NLnet application cutoff missing')
    month, day, year, clock, zone = deadline.groups()
    local = dt.datetime.strptime(f'{month} {day} {year} {clock}', '%B %d %Y %H:%M')
    cutoff = local.replace(tzinfo=dt.timezone(dt.timedelta(hours=1 if zone == 'CET' else 2)))
    text = ' '.join(' '.join(form.text).split())
    restrictions = ['Форма допускает индивидуальных заявителей. Конкретные требования зависят от фонда.']
    if 'open licences' in text:
        restrictions.append('Для результатов требуются открытые лицензии.')
    if 'European dimension' in text:
        restrictions.append('Для фондов ЕС проект должен иметь европейскую составляющую.')
    yield {'title': f'NLnet — открытый конкурс грантов, приём заявок до {local:%d.%m.%Y}',
           'url': announcement, 'registration_url': form_url, 'source': 'NLnet', 'category': 'grant',
           'deadline': cutoff.isoformat(), 'restrictions': ' '.join(restrictions),
           'description': 'Грантовый конкурс NLnet для технических проектов. Условия программы и форма подачи опубликованы организатором.'}

FSP_CALENDAR = "https://fsp-russia.ru/kalendar-meropriyatij/"
RUSSIAN_MONTHS = "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split()


class FspCalendar(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.cards = []
        self.pages = set()
        self.field = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        href = attrs.get("href", "")
        if tag == "div" and "events-card" in classes:
            self.cards.append({})
        if tag == "a" and "page-link" in classes and re.fullmatch(r"/kalendar-meropriyatij/\?p=[1-9]\d?", href):
            self.pages.add(urljoin(FSP_CALENDAR, href))
        if not self.cards:
            return
        if tag == "div" and "card-main-events__date" in classes:
            self.field = "date"
        if tag == "a" and "card-main-events__title" in classes and re.fullmatch(r"/kalendar-meropriyatij/[\w-]+/", href):
            self.cards[-1]["url"] = urljoin(FSP_CALENDAR, href)
            self.field = "title"

    def handle_data(self, data):
        if self.field:
            card = self.cards[-1]
            card[self.field] = card.get(self.field, "") + data

    def handle_endtag(self, tag):
        if (tag == "div" and self.field == "date") or (tag == "a" and self.field == "title"):
            self.field = None


def fsp_dates(label):
    match = re.fullmatch(
        r"(\d{1,2})(?:\s+([а-я]+))?(?:\s*[-–—]\s*(\d{1,2}))?\s+([а-я]+)\s+(\d{4})",
        label.casefold(),
    )
    if not match:
        return {}
    first, first_month, last, last_month, year = match.groups()
    try:
        end_month = RUSSIAN_MONTHS.index(last_month) + 1
        start_month = RUSSIAN_MONTHS.index(first_month or last_month) + 1
        start = dt.date(int(year) - (start_month > end_month), start_month, int(first))
        end = dt.date(int(year), end_month, int(last or first))
    except ValueError:
        return {}
    return {"start": start.isoformat(), "end": end.isoformat()} if start <= end else {}


def fsp(getter):
    pending = [FSP_CALENDAR]
    visited, seen = set(), set()
    while pending and len(visited) < 16:
        url = pending.pop(0)
        if url in visited:
            continue
        visited.add(url)
        page = FspCalendar(getter(url))
        pending.extend(sorted(page.pages - visited - set(pending)))
        for card in page.cards:
            if not card.get("title") or not card.get("url") or card["url"] in seen:
                continue
            seen.add(card["url"])
            title = " ".join(card["title"].split())
            label = " ".join(card.get("date", "").split())
            international = "международн" in title.casefold()
            if international:
                # This FSP edition is dated 2026 in the federation's announcement.
                if "global-coding-championship-cybersecurity-2026" not in card["url"]:
                    continue
                if not re.search(r"\b20\d{2}\b", label):
                    label += " 2026"
            elif not urlsplit(card["url"]).path.startswith("/kalendar-meropriyatij/ekp-"):
                continue
            yield dict(title=title, url=card["url"], source="ФСП", category="olympiad",
                       description=("Даты по календарю ФСП — " + label) if label else None,
                       tags=["programming", "fsp", "international-ru" if international else "domestic-ru"],
                       **fsp_dates(label))


def icpc(getter):
    url = "https://neerc.ifmo.ru/information/index.html"
    match = re.search(
        r"В сезоне\s+(20\d{2})[-–]20\d{2},\s+финальные соревнования Северной Евразии"
        r"[^<]*?\bс\s+(\d{1,2})\s+по\s+(\d{1,2})\s+([а-яё]+)",
        getter(url), re.I,
    )
    if not match:
        return
    year, first, last, month = match.groups()
    dates = fsp_dates(f"{first}–{last} {month} {year}")
    if dates:
        # Keep the edition URL stable so the Russian feed updates the existing row.
        yield dict(title=f"ICPC — финал Северной Евразии {year}",
                   url=urljoin(url, f"../regional/nef-{year}.html"),
                   source="ICPC", category="olympiad", **dates,
                   tags=["programming", "international-ru"],
                   restrictions="Финал для команд вузов, прошедших региональный отбор ICPC.")


HACKATHONS_SITE = "https://www.xn--80aa3anexr8c.xn--p1acf/"
HACKATHONS_FEED = "https://feeds.tildaapi.com/api/"


def hackathons_rus(getter):
    # Public feed settings used by the site's «Календарь ближайших хакатонов».
    params = urlencode({"feeduid": "617755803461", "recid": "488755787", "size": 30,
                        "sort[date]": "desc", "filters[date][>]": "now"})
    feed = json.loads(getter(HACKATHONS_FEED + "getfeed/?" + params))
    for item in feed["posts"][:30]:
        uid = item.get("uid", "")
        url = item.get("url", "")
        if not re.fullmatch(r"[a-z0-9]+", uid) or not url.startswith(HACKATHONS_SITE + "tpost/" + uid + "-"):
            continue
        detail = json.loads(getter(HACKATHONS_FEED + "getpost/?postuid=" + uid))["post"]
        title = item.get("title", "").strip()
        if not title:
            continue
        body = detail.get("text", "")
        link = re.search(r'<a\b[^>]*href="(https://hackrus\.ru/\d+/?)"[^>]*>\s*Зарегистрироваться\s*</a>', body, re.I)
        text = " ".join(unescape(re.sub(r"<[^>]+>", " ", body)).split())
        text = text.split("Хочешь узнавать о новых хакатонах")[0].strip()
        timing = {}
        dates = re.search(r"Дат[аы] проведения\s*:\s*(\d{1,2}(?:\s*[-–—]\s*\d{1,2})?\s+[а-яё]+\s+20\d{2})", text, re.I)
        if dates:
            timing.update(fsp_dates(dates[1]))
        registration = re.search(r"Регистрация до\s+(\d{1,2})\s+([а-яё]+)(?:\s+(20\d{2}))?", text, re.I)
        if registration:
            day, month, year = registration.groups()
            if not year:
                # Tilda dates can be editorial placeholders. Corroborate day and
                # month against the caption and reject implausible year offsets.
                try:
                    entry = dt.date.fromisoformat(item["date"][:10])
                    published = dt.date.fromisoformat(item["published"][:10])
                    if (entry.day == int(day) and RUSSIAN_MONTHS[entry.month - 1] == month.casefold()
                            and 0 <= (entry - published).days <= 180):
                        year = str(entry.year)
                except (KeyError, TypeError, ValueError):
                    pass
            if year:
                deadline = fsp_dates(f"{day} {month} {year}")
                if deadline:
                    timing["registration_end"] = deadline["end"]
        if not timing:
            continue
        parts = {part.strip() for part in item.get("parts", "").split(",")}
        category = "ctf" if "CTF" in parts else "hackathon"
        format_ = {frozenset({"online"}): "online", frozenset({"offline"}): "onsite",
                   frozenset({"online", "offline"}): "hybrid"}.get(frozenset(parts & {"online", "offline"}))
        yield dict(title=title, url=url, source="Хакатоны.рус", category=category,
                   format=format_, description=text[:1600], registration_url=link[1] if link else None,
                   tags=["ai", "ml"] if "DS/ML/AI" in parts else [],
                   registration_open=True if "Регистрация открыта" in parts else None, **timing)
