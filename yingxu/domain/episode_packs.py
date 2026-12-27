"""Resolve individual subtitle files across selected folders by series and episode."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from .matching import clean_token
from .releases import parse_release


@lru_cache(maxsize=8192)
def episode_key(name):
    item = parse_release(name)
    if (not item.complete or item.numbering != 'season_episode' or item.season is None
            or len(item.episodes) != 1 or not item.title or item.special):
        return None
    title = clean_token(item.title)
    return (title, item.season, item.episodes[0]) if title else None


def compatible(left, right):
    return (left.edition == right.edition and
            all(not a or not b or a == b for a, b in
                ((left.year, right.year), (left.air_date, right.air_date))))


def is_season_pack(record):
    """A language/edition collection for a single episode is still a chooser."""
    if len(record['prepared']) < 2:
        return False
    origin = episode_key(Path(record['association']['video']).name)
    if not origin:
        return False
    episodes = {key[2] for item in record['prepared']
                if (key := episode_key(item['name'])) and key[:2] == origin[:2]}
    return len(episodes) > 1


class EpisodeIndex:
    """Only a unique, complete episode can receive a suggestion from another folder."""

    def __init__(self, videos):
        self.videos = videos
        self.by_episode = defaultdict(list)
        for index, video in enumerate(videos):
            key = episode_key(video.name)
            if key:
                self.by_episode[key].append(index)

    def target(self, name, origin=None):
        key = episode_key(name)
        if not key:
            return None
        choices = self.by_episode.get(key, ())
        if not choices:
            return None
        if origin:
            parent = episode_key(origin.name)
            if not parent or parent[:2] != key[:2]:
                return None
        subtitle = parse_release(name)
        possible = []
        for index in choices:
            video = self.videos[index]
            info = parse_release(video.name)
            if not compatible(info, subtitle):
                continue
            if origin:
                original = parse_release(origin.name)
                if original.year and any(x.year and x.year != original.year for x in (info, subtitle)):
                    continue
                # The original download can break a tie only for its own episode.
                if origin == video:
                    return index
            possible.append(index)
        return possible[0] if len(possible) == 1 else None
