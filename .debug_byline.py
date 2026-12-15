from pathlib import Path
p = Path('/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/scripts/sync_two_vaults.py')
lines = p.read_text().splitlines(True)
for i, line in enumerate(lines):
    if line.strip() == 'sync("Laptop")' and i > 100:
        lines[i] = '            print("LAPTOP_R", sync("Laptop"))\n'
        lines[i + 1] = '            print("DESKTOP_R", sync("Desktop"))\n'
        break
else:
    raise SystemExit('not found')
p.write_text(''.join(lines))
