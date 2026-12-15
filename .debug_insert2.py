from pathlib import Path
p = Path('/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/scripts/sync_two_vaults.py')
s = p.read_text()
s = s.replace('            sync("Desktop")  # the new rule takes effect on the next round\n',
              '            print("DESKTOP1", sorted(notes(desktop)), (desktop / ".frostflake/sync.json").read_bytes() if (desktop / ".frostflake/sync.json").exists() else None)\n            sync("Desktop")  # the new rule takes effect on the next round\n            print("DESKTOP2", sorted(notes(desktop)), (desktop / ".frostflake/sync.json").read_bytes() if (desktop / ".frostflake/sync.json").exists() else None)\n', 1)
s = s.replace('            assert sync("Laptop")["pushed"] == 2\n', '            print("LAPTOP_PUSH", sync("Laptop"))\n', 1)
p.write_text(s)
