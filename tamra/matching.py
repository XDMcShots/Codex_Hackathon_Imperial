"""Rank eligible partners by requested capability coverage and numeric cost."""

from collections.abc import Iterable

from tamra.gaps import Gap
from tamra.models import Partner


def rank_partners(partners: Iterable[Partner], gap: Gap) -> list[Partner]:
    required = set(gap.required)
    requested = required.union(gap.preferred)

    def rank(partner: Partner) -> tuple[int, int, int, str]:
        low, high = partner.cost_band_thb.split("-")
        coverage = len(requested.intersection(partner.capabilities))
        return -coverage, int(low), int(high), partner.partner_id

    return sorted((p for p in partners if required.issubset(p.capabilities)), key=rank)
