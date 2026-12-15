# Screenshots for the README (docs/screenshots), run by scripts/gui-smoke.sh:
#   scripts/build.sh linux && scripts/gui-smoke.sh /tmp/shots scripts/gui-steps/readme.sh
# Coordinates are for the 1200×780 window at the top left of the 1280×800 screen.
open_production() {
  x mousemove 150 126 click 1
  sleep 4
  x key Return            # trust the jump host (first launch only; harmless later)
  sleep 3
}
for run in "light en" "light zh-CN" "dark zh-CN"; do
  set -- $run
  launch "$1" "$2"
  # x of the Search and Settings tabs (the labels differ in width)
  if [ "$2" = en ]; then tab_search=675 tab_settings=768; else tab_search=615 tab_settings=690; fi
  sleep 3
  open_production
  x mousemove 330 200 click 1   # movies
  sleep 2
  x mousemove 800 320 click 1   # second document
  shot "documents-$1-$2" 1.5
  x key Escape
  x mousemove $tab_search 132 click 1   # Search tab
  sleep 1
  x type "light"
  shot "search-$1-$2" 2
  x mousemove $tab_settings 132 click 1   # Settings tab
  sleep 2
  x mousemove 560 245 click 1   # searchableAttributes
  shot "settings-$1-$2" 1.5
  x mousemove 150 126; sleep 0.5; x mousemove 262 126 click 1   # edit the connection
  shot "conn-editor-$1-$2" 1.5
  quit
done
