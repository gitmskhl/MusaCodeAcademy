import re
from urllib.parse import unquote, urlsplit

from app.core.config import settings


def homework_target(url: str):
    """Recognize platform lesson/step links without fetching any supplied URL."""
    try:
        parsed = urlsplit(url)
        if parsed.netloc:
            platform = urlsplit(settings.frontend_url)
            if (parsed.hostname, parsed.port) != (platform.hostname, platform.port):
                return None
        path = unquote(parsed.path).rstrip("/")
    except ValueError:
        return None
    match = re.fullmatch(r"/([^/]+)/(steps|lessons)/([0-9]+)(/steps)?", path)
    if not match:
        return None
    slug, kind, record_id, suffix = match.groups()
    if (kind == "steps" and suffix) or len(record_id) > 10 or not 0 < int(record_id) <= 2_147_483_647:
        return None
    return slug.lower(), kind, int(record_id)
