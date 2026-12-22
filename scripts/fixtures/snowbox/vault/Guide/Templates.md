---
tags: [guide]
---
# Templates

A template is a note in the `Templates` folder whose body is copied into a new note or inserted at the cursor. Variables in double curly braces are filled in when the template is used.

## How to do it

1. Put a note in `Templates/`. This vault has [[Templates/Field note]] for a plain field note and [[Templates/Project]] as the Project type's template.
2. Create a note from a template: open a folder such as `Field notes` in the Files panel, click **New** and choose **New note from template**; or click **New note** at the top of the sidebar and pick a **Template** and a **Folder** in the dialog.
3. Insert a template into the note you are editing: type `/` and choose **Insert template**, or press `Ctrl+K` and run **Insert template…**.
4. Use the variables `{{title}}`, `{{type}}`, `{{date}}`, `{{year}}`, `{{month}}`, `{{day}}`, `{{time}}` and `{{datetime}}`. A variable that does not exist is reported instead of being left in the note.

## Try it now

Click **New note** at the top of the sidebar, type a title such as `Morning at the shelf`, choose **Field note** under **Template**, open **Folder** and choose `Field notes`, and click **Create note**. The new note gets its title and date from [[Templates/Field note]]. The **New note from template** dialog in the Files panel uses the open folder and the template's name as the title. `Templates/Project.md` also defines the Project object type described in [[Guide/Objects|Objects]].
