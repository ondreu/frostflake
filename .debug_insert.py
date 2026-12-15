from pathlib import Path
p = Path('/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/scripts/sync_two_vaults.py')
s = p.read_text()
s = s.replace('            assert notes(desktop) == notes(laptop)\n', '            print("AFTER1_L", sorted(notes(laptop)))\n            print("AFTER1_D", sorted(notes(desktop)))\n            assert notes(desktop) == notes(laptop)\n', 1)
p.write_text(s)
