---
tags: [guide]
---
# Objects

An object is a note created from a template that declares a `type` and shared properties. This vault has one type, **Project**, defined by [[Templates/Project]].

## How to do it

1. Click the arrow next to **New note** and choose **Project**. Frostflake creates the note from the template in the `Projects` folder and opens it with its title selected.
2. The template declares `status` (pre-set to `Todo`) and `completed` (false). Notes of the type can hold other frontmatter fields too, such as `priority`, `due` and `budget`. Edit any of them in **Properties**.
3. **Settings > Objects** lists the type. **Edit** changes its name, folder, template and properties; a rename updates the `type` field in its notes.

## Try it now

Open [[Projects/Glacier]]. Its Properties show `status: In progress`, `priority: high`, `due: 2026-12-14`, `completed: false` and `budget: 120`. Change `status` in Properties and see [[Projects/Projects.base]] update. The other sample Projects are [[Projects/Aurora]] and [[Projects/Rime]].
