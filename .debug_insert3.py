from pathlib import Path
p = Path('/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/sync-frostflake/scripts/sync_two_vaults.py')
s = p.read_text()
s = s.replace('''            sync("Laptop")
            sync("Desktop")  # the new rule takes effect on the next round
            sync("Desktop")
''', '''            print("LAPTOP_PUSH", sync("Laptop"))
            print("DESKTOP_R1", sync("Desktop"))
            print("DESKTOP_R2", sync("Desktop"))
            print("DESKTOP_FILES", sorted(str(x.relative_to(desktop)) for x in desktop.rglob("*") if x.is_file()))
            print("CONFIG", (desktop / ".frostflake/sync.json").read_bytes() if (desktop / ".frostflake/sync.json").exists() else None)
''', 1)
p.write_text(s)
