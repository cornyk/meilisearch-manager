#!/usr/bin/env bash
# Fills a Meilisearch server with sample data for screenshots and manual tests:
# a "movies" index (filters, facets, synonyms), a "products" index with large
# numeric IDs, an empty "logs" index, a failed task and a search-only key.
# Usage: scripts/seed.sh <url> <master key>   (needs curl; run where <url> is reachable)
set -euo pipefail
URL="${1:?usage: seed.sh <url> <key>}" KEY="${2:?usage: seed.sh <url> <key>}"
req() { curl -sf -X "$1" "$URL$2" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' ${3:+--data-binary "$3"}; }
wait_tasks() {
  for _ in $(seq 120); do
    req GET '/tasks?statuses=enqueued,processing&limit=1' | grep -q '"total":0' && return 0
    sleep 0.5
  done
  echo "tasks did not finish" >&2; return 1
}

titles=("The Quiet Harbor" "Northern Lights" "A Long Way Home" "Paper Moons" "The Last Orchard" "City of Glass"
  "Winter Garden" "Echoes of Summer" "The Clockmaker" "Silent River" "Red Lantern Street" "Blue Mountain Diary"
  "The Silk Road Inn" "Midnight Ferry" "Golden Hour" "The Lighthouse Keeper" "Small Town Lights" "Under the Banyan Tree"
  "Iron and Rain" "The Cartographer" "Seven Bridges" "Salt and Pepper" "The Observatory" "Falling Leaves")
genres=(drama comedy documentary thriller romance animation)
docs="["
for i in "${!titles[@]}"; do
  id=$((i + 1)) g1=${genres[$((i % 6))]} g2=${genres[$(((i * 5 + 2) % 6))]}
  year=$((1985 + (i * 7) % 39)) rating=$(((i * 37) % 50 + 50))
  [ "$i" -gt 0 ] && docs+=","
  docs+="{\"id\":$id,\"title\":\"${titles[$i]}\",\"genres\":[\"$g1\",\"$g2\"],\"year\":$year,\"rating\":$((rating / 10)).$((rating % 10)),"
  docs+="\"overview\":\"A ${g1} about ${titles[$i],,}, set in $year.\",\"cast\":{\"lead\":\"Actor $id\",\"support\":[\"Actor $((id + 30))\"]}}"
done
docs+="]"

req POST /indexes '{"uid":"movies","primaryKey":"id"}' >/dev/null
req POST /indexes '{"uid":"products","primaryKey":"sku_id"}' >/dev/null
req POST /indexes '{"uid":"logs"}' >/dev/null
wait_tasks
req PATCH /indexes/movies/settings '{"filterableAttributes":["genres","year","rating"],"sortableAttributes":["year","rating"],"searchableAttributes":["title","overview","cast.lead"],"synonyms":{"film":["movie"],"movie":["film"]},"stopWords":["the","a","of"]}' >/dev/null
req POST /indexes/movies/documents "$docs" >/dev/null
prods="["
for i in $(seq 1 60); do
  [ "$i" -gt 1 ] && prods+=","
  prods+="{\"sku_id\":$((9007199254740990 + i * 1000)),\"name\":\"Product $i\",\"price\":$((i * 13 % 200)).99,\"stock\":$((i * 7 % 40)),\"tags\":[\"t$((i % 5))\"]}"
done
prods+="]"
req POST /indexes/products/documents "$prods" >/dev/null
req PATCH /indexes/products/settings '{"filterableAttributes":["tags","price"],"sortableAttributes":["price"]}' >/dev/null
# A failed task (a filter on a field that is not filterable).
req POST /indexes/movies/documents/delete '{"filter":"title = x"}' >/dev/null
wait_tasks
req POST /keys '{"name":"Frontend search","description":"Search only, movies","actions":["search"],"indexes":["movies"],"expiresAt":null}' >/dev/null
echo "seeded $URL"
