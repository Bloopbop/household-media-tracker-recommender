"""Hand-written TMDB, OMDb and TVmaze responses for the made-up vault in
fixtures/vault-import.json, shared by vault_import.py and vault_notes.py.
Nothing here is live service data.
"""
import base64, json, re
from pathlib import Path
from urllib.parse import urlparse, parse_qs

BUNDLE = str(Path(__file__).with_name("fixtures") / "vault-import.json")  # made-up vault, converted
CORS = {"access-control-allow-origin": "*"}
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")

MOVIES = {101: ("Sample Film", "2004-03-19", "Dee Rector"), 301: ("Twin Title", "2010-05-01", "Ann Maker"),
          302: ("Twin Title", "2010-09-01", "Bob Other"), 401: ("Obscure Things Part II", "1992-01-01", "Someone"),
          601: ("Not For Us", "2020-02-02", "X"), 701: ("Maybe Later", "1999-01-01", "Y")}
SERIES = {202: ("Sample Show", "2011-01-09", "Cree Ator", ["US"]), 203: ("Sample Show", "2011-02-01", "Other Writer", ["GB"]),
          501: ("Docu Series", "2020-04-01", "Doc Maker", ["US"])}
def m(i): t, d, _ = MOVIES[i]; return {"id": i, "title": t, "original_title": t, "release_date": d, "poster_path": f"/p{i}.png", "popularity": 5}
def s(i): t, d, _, c = SERIES[i]; return {"id": i, "name": t, "original_name": t, "first_air_date": d, "poster_path": f"/p{i}.png", "origin_country": c, "popularity": 5}
MOVIE_SEARCH = {"Sample Film": [101], "Twin Title": [301, 302], "Obscure Thing": [401], "Maybe Later": [701], "Sample": [101], "Not For Us": [601]}
TV_SEARCH = {"Sample Show": [202, 203], "Sample": [202]}
MULTI = {"Docu Series": [("tv", 501)], "Not For Us": [("movie", 601)], "Obscure Thing": [("movie", 401)], "Sample": [("movie", 101), ("tv", 202)]}

def details_movie(i):
    t, d, director = MOVIES[i]
    return {**m(i), "runtime": 100, "genres": [{"name": "Drama"}], "vote_average": 7, "vote_count": 10, "original_language": "en",
            "production_countries": [], "status": "Released", "credits": {"cast": [], "crew": [{"name": director, "job": "Director"}]},
            "keywords": {"keywords": []}, "external_ids": {"imdb_id": f"tt{i:07d}"}, "recommendations": {"results": []},
            "similar": {"results": []}, "watch/providers": {"results": {}}}
def details_tv(i):
    t, d, creator, c = SERIES[i]
    return {**s(i), "last_air_date": "2022-01-01", "episode_run_time": [30], "genres": [{"name": "Comedy"}], "vote_average": 7,
            "vote_count": 10, "original_language": "en", "created_by": [{"name": creator}], "status": "Ended", "number_of_seasons": 2,
            "credits": {"cast": []}, "keywords": {"results": []}, "external_ids": {"imdb_id": f"tt{i:07d}"},
            "recommendations": {"results": []}, "similar": {"results": []}, "watch/providers": {"results": {}}}

def mock(ctx):
    def j(route, body, status=200):
        route.fulfill(status=status, headers={**CORS, "content-type": "application/json"}, body=json.dumps(body))
    def tmdb(route):
        u = urlparse(route.request.url); q = parse_qs(u.query).get("query", [""])[0]; path = u.path
        if "/discover/" in path or "/trending/" in path: return j(route, {"results": []})  # phase 2 gathers candidates
        if path.endswith("/search/movie"): return j(route, {"results": [m(i) for i in MOVIE_SEARCH.get(q, [])]})
        if path.endswith("/search/tv"): return j(route, {"results": [s(i) for i in TV_SEARCH.get(q, [])]})
        if path.endswith("/search/multi"):
            return j(route, {"results": [{**(m(i) if k == "movie" else s(i)), "media_type": k} for k, i in MULTI.get(q, [])]})
        hit = re.search(r"/(movie|tv)/(\d+)$", path)
        if hit:
            i = int(hit.group(2))
            if hit.group(1) == "movie" and i in MOVIES: return j(route, details_movie(i))
            if hit.group(1) == "tv" and i in SERIES: return j(route, details_tv(i))
        hit = re.search(r"/find/tt(\d+)$", path)
        if hit:
            i = int(hit.group(1))
            return j(route, {"movie_results": [{"id": i}] if i in MOVIES else [], "tv_results": [{"id": i}] if i in SERIES else []})
        return j(route, {"status_message": "not found"}, 404)
    ctx.route("https://api.themoviedb.org/**", tmdb)
    ctx.route("https://www.omdbapi.com/**", lambda r: j(r, {"Response": "True", "imdbRating": "7.0", "imdbVotes": "1,000", "Metascore": "60", "Ratings": []}))
    ctx.route("https://api.tvmaze.com/**", lambda r: j(r, {}))  # imported series ask TVmaze for their episodes; none are listed
    ctx.route("https://image.tmdb.org/**", lambda r: r.fulfill(status=200, headers={**CORS, "content-type": "image/png"}, body=PNG))
