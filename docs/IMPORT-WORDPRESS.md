# Importing from WordPress

**Settings → Tools → Import from WordPress** reads the export file WordPress
makes and brings its content into Justflows. Administrators only.

## What moves and what does not

| From WordPress                          | In Justflows                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| Posts and pages                         | Posts and pages, as blocks you can edit                                                       |
| Block-editor blocks                     | The matching Justflows block (see [Block mapping](#block-mapping))                            |
| Block spacing, colours, alignment, width | The block's style settings (see [Block styling](#block-styling))                              |
| Menus                                   | Menus, with links to the imported pages, posts, categories and tags (see [Menus](#menus))    |
| Front page                              | The home page, when you pick it after the preview (see [Home page](#home-page))               |
| Classic-editor content                  | Paragraphs, headings, lists, images, quotes, code, tables, embeds                             |
| Images and files (media library)        | Media library items, with alt text and caption; content links point at the new copies       |
| Links to the old site's pages            | Paths on this site (`https://old.example.com/about/` becomes `/about/`)                       |
| Featured image                          | The entry's featured image                                                                    |
| Categories (with parents) and tags      | Categories and tags, assigned to the posts                                                    |
| Author                                  | The user with the same email address, or you                                                  |
| Publish date, excerpt, slug             | Kept                                                                                          |
| Old URLs (`/2024/01/my-post/`, `/?p=12`) | 301 redirects to the new entry, when you turn this on                                         |
| Theme colours, fonts, header, footer, logo, icon | Design settings, with the [Justflows Export plugin](#justflows-export-plugin) and **Import design** on |

Not imported:

- **The theme itself, from a plain export file.** Its fonts, colour palette,
  header and footer are not in the WordPress export file. Use the
  [Justflows Export plugin](#justflows-export-plugin) to bring them along, or
  choose a Justflows theme and set its colours and fonts in the customizer.
  The theme's PHP templates and other page templates are never imported.
- **Page-builder layouts and plugin features.** Elementor, Divi, WPBakery and
  similar builders store layouts as shortcodes or their own blocks. Their
  content is kept as an HTML block and listed in the report, so you can rebuild
  those parts with Justflows blocks, a theme or a plugin.
- **Comments and custom post types.** Other post types are counted as skipped
  in the report.
- **Page hierarchy.** Justflows pages have no parent page. Pages that had one
  are listed as a warning, so you can check their addresses.

Forms, shop products and SEO data from WordPress plugins are not moved either.

## Steps

1. In WordPress, go to **Tools → Export**, choose **All content** and download
   the file. With **All content**, the media library comes along. An export of
   only posts or pages still works: the importer downloads the images that the
   content links to.
2. In Justflows, open **Settings → Tools → Import from WordPress** and choose the
   `.xml` file. The file can be up to 50 MB. A `.zip` made by the
   [Justflows Export plugin](#justflows-export-plugin) works here too, and
   brings the design along.
3. Choose the options (below) and click **Preview**. The preview writes nothing
   and downloads nothing. It shows what would be created, how many files would
   be downloaded, which blocks and shortcodes would be kept as HTML, and the
   warnings.
4. If the export has published pages, the preview adds a **Home page** list.
   Pick the page that was the front page in WordPress, or keep the current home
   page (the default). A page whose address looks like a home page is marked.
5. Click **Import**. The import runs on the server in the background: the card
   shows each step (categories and tags, images and files, posts and pages,
   redirects) with a progress bar. You can leave the page; when you come back,
   it shows the import again. When it is done, the card shows the report.

Keep the WordPress site online until the import is done: images are downloaded
from it. If it is already offline, or blocks downloads, add the uploads folder
as a .zip instead (see [Uploads folder as a .zip](#uploads-folder-as-a-zip)).

One import runs per site at a time. **Cancel import** stops it between files
and entries; what was imported so far stays. If the server restarts during an
import, the card says the import stopped. In both cases, run the import again
with the same file: it skips what is already there and continues with the rest
(see [Importing again](#importing-again)). **Dismiss** hides the last report;
reports are kept for a day.

### Options

| Option                                    | Default | What it does                                                                                                                                                |
| ----------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Import images and files**               | On      | Downloads uploads into the media library and points content at them. Off: images keep loading from the old WordPress site.                                  |
| **Publish what is published in WordPress** | Off     | Off: every entry arrives as a draft, like a new entry. On: entries published in WordPress are published here, with their WordPress publish date.            |
| **Redirect old WordPress addresses**      | Off     | Adds a 301 redirect from each published entry's old path and from `/?p=<id>` to the new entry, in the [Redirect manager](REDIRECTS.md).                     |
| **Import design**                          | Off     | Only for a [Justflows Export plugin](#justflows-export-plugin) package. Replaces the site's colours, fonts, header, footer, logo and icon with the WordPress site's (see [What Import design changes](#what-import-design-changes)). |

Password-protected and scheduled entries always arrive as drafts. Set their
visibility or schedule in the editor.

### Plan limits

On a multisite or hosted plan, the import goes through the same checks as
work done by hand in the admin, for the site it runs on:

- Each entry counts against the content and page/post limits, and each file
  against the media file and storage limits. When a limit is reached, the
  import stops and the report says why (`stopped`); what was imported so far
  stays.
- Without **Tools** on the plan, the importer is not available, in the admin or
  through the API (`403`).
- Without **Redirects** on the plan, the redirect option is hidden and the API
  ignores `createRedirects`.
- Without **Design** on the plan, menus are counted but not created, and the
  report says so (`menusUnavailable`). **Import design** is not offered either,
  and the API ignores it (`designUnavailable`).

## Importing again

The importer remembers each entry it created by its WordPress GUID. Importing
the same export again skips those entries, reuses files that are already in the
media library and existing categories and tags, and imports only what is new.
An entry you moved to the trash counts as gone and is imported again.

Redirects are only made for published entries, because a draft has no public
address. To add them later, publish the entries, then import the same file again
with **Redirect old WordPress addresses** on. Redirects that already exist,
and old paths that are now real pages on this site, are left alone.

## Media

Each upload is stored once, however many sizes WordPress made of it:
`photo.jpg`, `photo-300x200.jpg` and `photo-scaled.jpg` all point at the same
media item. The file is named after its WordPress folder, such as
`2024-01-photo.jpg`, which is how a second import finds it again.

The importer first tries the original file and then the resized copy the content
uses. Downloads follow the same rules as other server-side fetches: HTTP or HTTPS
on ports 80 and 443, no private, loopback or link-local addresses (also after a
redirect), a 60-second timeout per file and the upload size limit
(`JF_MAX_UPLOAD_MB`). Files go through the normal media checks: allowed types,
contents that match the type, and the media library quota. A file that cannot be
downloaded or is refused is listed in the report; the entries that use it keep
the old URL.

Links in the content to the old site's own pages become paths on this site,
such as `/about/`, so nothing sends visitors back to the WordPress host. When
the new addresses differ, turn on **Redirect old WordPress addresses** so those
paths still arrive. Links to files under `/wp-content/` are left alone: a file
the import could not bring still loads from the old site.

## Uploads folder as a .zip

When the old site is offline, or its host blocks downloads, the importer can
take images and files from a copy of the `wp-content/uploads` folder:

1. Get the folder from your host's file manager, by FTP or from a backup, and
   zip it. Zipping the `uploads` folder itself, its contents, or the whole
   `wp-content` folder all work: the importer reads each file's path from
   the `uploads/` folder down, such as `2024/01/photo.jpg`.
2. Under **Import images and files**, click **Add uploads folder (.zip)** and
   choose it, next to the `.xml` export.
3. **Preview** reports how many files the .zip holds for this import and
   lists the ones it does not.

With a .zip, nothing is downloaded. A file the content needs that is not in
the .zip is listed as "Not in the uploads .zip", and the entries that use it
keep the old URL. When the original is missing, a resized copy in the .zip
(`photo-1024x683.jpg`) is used instead.

The .zip can be up to 2 GB (`JF_IMPORT_UPLOADS_MAX_MB`); a reverse proxy in
front of Justflows may allow less, so raise its request size limit too. Each
file in it still has to fit the upload size limit and pass the normal media
checks. The .zip is not unpacked: the importer reads the files it needs
straight from it, and refuses a .zip with paths outside its own folder, an
encrypted file, or a file that is larger than it claims. The .zip waits in the
server's temp folder while the import runs, and is deleted when it ends (or
after a day, if the server stopped in the meantime). It is never kept.

## Block mapping

| WordPress block                                         | Justflows block                       |
| ------------------------------------------------------- | ------------------------------------- |
| Paragraph, Verse                                        | Paragraph                             |
| Heading                                                 | Heading                               |
| List (nested lists too)                                 | List                                  |
| Quote, Pullquote                                        | Quote                                 |
| Code, Preformatted                                      | Code                                  |
| Image                                                   | Image                                 |
| Gallery, `[gallery]`                                    | Columns, one image per column         |
| Columns (2 to 4) / Column                               | Columns / Column                      |
| Group, Row, Stack                                       | Group                                 |
| Buttons / Button                                        | Buttons / Button                      |
| Cover                                                   | Cover                                 |
| Media & Text                                            | Media & Text                          |
| Details                                                 | Details                               |
| Table                                                   | Table                                 |
| Separator / Spacer                                      | Divider / Spacer                      |
| Embed, a bare YouTube/Vimeo/… URL, `[embed]`            | Embed                                 |
| Video / Audio / File                                    | Video / Audio / File                  |
| Custom HTML                                             | HTML                                  |
| `[caption]`                                             | Image with caption                    |
| More, Page break                                        | Left out                              |
| Anything else (other blocks, shortcodes, iframes)       | HTML block, listed in the report      |

A third-party block that only wraps other blocks is unwrapped, so the blocks
inside stay editable. HTML blocks are cleaned the same way as any HTML block:
scripts, event handlers and iframes are removed. An iframe from YouTube or Vimeo
becomes an Embed block; other iframes are listed in the report.

Justflows themes show pages edge to edge and expect their content in sections.
So a page's blocks are placed in a Section with a Container, which gives the
text the theme's content width and side padding; a Cover stays full width on
its own. The blog page's post list gets a wide Container. Posts are left as
they are: themes already show them in a column.

## Block styling

Block-editor blocks keep their look where Justflows has the same setting. The
values are rounded to the nearest step of the theme's scale, so the page
follows the theme instead of fixed pixel sizes.

| WordPress setting                                  | Justflows style setting                                |
| -------------------------------------------------- | ------------------------------------------------------ |
| Padding (top, bottom, sides), margin (top, bottom) | Spacing, nearest space step; `clamp()` values are left out |
| Wide and full width (groups, columns, covers…)     | Width                                                  |
| Text alignment                                     | Text alignment                                         |
| Minimum height in `vh`                             | Minimum height                                         |
| Font size (preset or length)                       | Font size, nearest type step                           |
| Border radius                                      | Corner radius: none, small, medium, large or pill      |
| Background and text colour (custom values)         | Background and text colour                             |

A colour picked from the WordPress theme's palette is stored as a name (such as
`primary`), and the export does not hold the palette. Those colours are left
out, and the report counts the blocks that used one (`themeColors`).

## Menus

Every WordPress menu becomes a Justflows menu with the same name and slug, under
**Design → Design → Menus**:

- Links to pages and posts point at the imported entry, so they keep working
  when its address changes.
- Links to a category or tag point at its archive.
- Custom links to the old site become paths on this site (`/contact/`). A path
  that was an imported entry's old address links to that entry. Links to other
  sites stay as they are, and **Open in new tab** is kept.
- Nested items stay nested, up to 4 levels and 40 items per level.

A link whose page or post was not imported is left out; its children move up a
level. The report counts what was left out (`menuItemsDropped`). A menu whose
slug the site already has is not changed, so importing again does not duplicate
menus (`menusExisting`). The export file does not say where the theme showed
each menu: put a menu in the header or footer under **Design → Design →
Header** or **Footer**. A [Justflows Export plugin](#justflows-export-plugin)
package does say, and with **Import design** on, the header and footer menus
are set for you.

## Home page

The export file does not say which page was the front page. After **Preview**,
pick it under **Home page**. With a
[Justflows Export plugin](#justflows-export-plugin) package, the front page
WordPress used is already picked. The import then makes that page the site's home page,
the same as **Design → Design → Home page**. With **Publish what is published
in WordPress** off, the page arrives as a draft: publish it so visitors see it
(`homePageDraft`).

## Justflows Export plugin

The WordPress export file holds content, not the look of the site. The
**Justflows Export** plugin for WordPress adds what the export leaves out: the
theme's colours and fonts, the header and footer, which menu sits where, the
front page and posts page, the site logo and icon, and the theme's own images.
It packs all of that, the normal export file and, optionally, the uploads
folder into one `.zip` that the importer reads.

Download `justflows-export.zip` from the
[latest release](https://github.com/JustFlows/justflows-wordpress/releases/latest)
of the plugin and install it in WordPress under **Plugins → Add New → Upload
Plugin**. The source is at
[JustFlows/justflows-wordpress](https://github.com/JustFlows/justflows-wordpress).
It needs WordPress 6.2 or later, PHP 7.4 or later and
the PHP `zip` extension. The plugin is maintained apart from Justflows itself,
under GPL-2.0-or-later like WordPress.

### Building the export

1. In WordPress, open **Tools → Export to Justflows**. Only administrators
   (who can also use **Tools → Export**) see it.
2. Leave **Include the uploads folder** on to pack `wp-content/uploads` too, so
   the importer does not have to download anything. The page shows how large
   the folder is. Turn it off when the site stays online during the import, or
   when the folder is too large to upload.
3. Click **Build export**. The plugin works in short steps, so a slow host
   does not time out, and shows the progress. Then click **Download**.

The `.zip` is built in a folder under `wp-content/uploads` that web visitors
cannot open, and it is deleted from the WordPress server once it is
downloaded, with **Delete and start over**, after a day, or when the plugin is
deactivated.

### Importing the package

In **Settings → Tools → Import from WordPress**, choose the plugin's `.zip`
instead of an `.xml` file. Everything else works as with a plain export: the
same options, preview, background job and report. On top of that:

- **Menus** come from the package. It knows which menu the theme showed in the
  header and footer, including navigation menus that block themes keep outside
  the export file.
- **Home page**: the preview picks the page WordPress showed as the front page.
  The page WordPress used for posts becomes the blog page when the import sets
  the home page, with a post list added (see [Blog layout](THEMES.md#blog-layout)).
- **Theme images** (images the theme ships, such as those its patterns put into
  pages) go into the media library, and content that uses them points at the
  new copies.
- **Uploads**: when the package holds the uploads folder, images and files come
  from it, as with [Uploads folder as a .zip](#uploads-folder-as-a-zip).
- **Import design** appears as an extra option. It is off by default, because
  it replaces the site's current design settings (see below). The preview lists
  each design change it would make.

### What Import design changes

| From WordPress                                         | In Justflows                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Site title and tagline                                 | **Settings → General** site name and description                                                      |
| Site logo                                              | The active theme's logo, as a media library item                                                      |
| Site icon                                              | The favicon, as a media library item                                                                  |
| Background and text colour                             | Customizer background and text colour                                                                 |
| Button colour, else link colour, else your own palette colour | Customizer primary colour; hover, surface, muted and border are derived from it and the background |
| Body and heading font, with the theme's font files     | Customizer body and heading font; `.woff2`/`.woff` files go into the media library with an `@font-face` rule in **Additional CSS** |
| Body font size, heading weight, line height, letter spacing, H1–H3 sizes | The customizer's typography and heading settings, within their ranges        |
| Content and wide width                                 | Customizer content width and wide width, within their ranges                                          |
| Header (block themes)                                  | A header named "Imported from WordPress", made the default: logo and title as in the WordPress header, with the header menu |
| Footer (block themes)                                  | The site footer, as blocks (see [Block mapping](#block-mapping)); site logo, title, tagline and navigation become the Justflows site blocks |
| Menu in the header or footer location                  | The customizer's header and footer menu                                                               |

Design settings are saved to the active theme and published. The header and
footer keep their earlier versions in their history, so you can go back to
them under **Design → Design → Header** and **Footer**; earlier customizer
values are not kept, so note them first if you may want them back.

A colour or font that is not a plain value (a `color-mix()`, a value from a
plugin's stylesheet) is left out, and the customizer keeps its own. Fluid font
sizes use their largest size.

**Classic themes** (themes without `theme.json` block templates) have no
header or footer the importer can read: their layout is PHP code. The import
brings the colours and fonts the theme stores, the logo, icon, menus and home
page, and the report warns that the header and footer must be rebuilt
(`classicTheme`). Pick a Justflows theme and set the header and footer under
**Design**.

A classic theme's colours and fonts only come along when the theme stores them
as settings (in the WordPress customizer). Many themes set them in their own
stylesheet instead; the importer does not read stylesheets, so set those
colours and fonts in the Justflows customizer. The button and link colours
WordPress reports for a classic theme are its own defaults (a dark grey
`#32373c` button), not the theme's, so they are not used.

### Limits

- The package can be up to 2 GB (`JF_IMPORT_UPLOADS_MAX_MB`), the export file
  inside it up to 50 MB and `site.json` up to 5 MB. A reverse proxy in front of
  Justflows may allow less; raise its request size limit too.
- Each file in the package has to fit the upload size limit and pass the normal
  media checks. Theme files the media library does not take, such as SVG
  images, stay out and are listed in the report.
- Only `.woff2` and `.woff` font files are imported; other formats keep the
  font name, so the browser falls back to the next font in the stack.
- The header becomes Justflows header settings (logo, title, menu, layout), not
  a copy of each block in the WordPress header. Block themes with very custom
  headers need a look under **Design → Design → Header**.
- Page templates other than the header and footer (single post, archive,
  404) are not imported: Justflows themes provide those.
- Without **Design** on the plan, the design option is not offered and the API
  ignores `importDesign` (`designUnavailable`).

The package is read in place, never unpacked, with the same checks as an
uploads .zip: no paths outside its folder, no encrypted files, no file larger
than it claims. It waits in the server's temp folder while the import runs
and is deleted when it ends.

### Privacy

`export.xml` is the normal WordPress export, with the authors' names and email
addresses. `site.json` holds the site's public settings and theme styles, the
menus and the header and footer markup. The plugin adds no user accounts,
passwords, comments, plugin settings or database credentials.

### Package format

```text
justflows-export-<site>-<date>.zip
├── export.xml        the WordPress export (WXR), all content
├── site.json         site settings, styles, templates, menus (below)
├── site/             logo and site icon
├── fonts/            the theme's font files
├── theme-assets/     theme images used by the content or templates, by theme folder
└── uploads/          wp-content/uploads (optional)
```

`site.json`, version 1. Paths are relative to the root of the `.zip`; WordPress
ids are strings.

| Field                     | Holds                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `format`, `version`       | `"justflows-wordpress-export"` and `1`. The importer refuses other formats and newer versions.               |
| `generator`               | Plugin and WordPress version, and when the export was made                                                   |
| `site`                    | `title`, `tagline`, `language`, `url`, `permalinkStructure`, `logo` and `favicon` (paths in `site/`, or null) |
| `theme`                   | `name`, `stylesheet`, `template`, `blockTheme`, and `urls` (the theme folders' addresses)                    |
| `reading`                 | `showOnFront` (`page` or `posts`), `frontPage` and `postsPage` (WordPress ids or null), `postsPerPage`        |
| `styles.palette`, `gradients`, `fontSizes`, `spacingSizes` | The `theme.json` presets, each with `origin`: `default`, `theme` or `custom` (set in the Site Editor) |
| `styles.fontFamilies`     | `slug`, `name`, `fontFamily` (the CSS stack), `origin`, `fontFace` with `src` paths in `fonts/`               |
| `styles.layout`           | `contentSize` and `wideSize`                                                                                  |
| `styles.global`           | The merged global styles: `color`, `typography`, `spacing`, and `elements` (link, button, heading, h1–h6)    |
| `templates`               | Block themes only: the `header` and `footer` markup, patterns expanded, and `frontPage` (`slug`, `content`) or null |
| `classic`                 | Classic themes only: `themeMods` (the theme's colour, font and background settings) and `customCss`         |
| `menus`                   | Every menu: `key`, `name`, `slug`, `source` (`menu`, `navigation`, `template` or `pages`), `locations` (`slug`, `label`), and nested `items` (`title`, `type`, `object`, `objectId`, `url`, `target`, `children`) |
| `files.themeAssets`       | Theme files in the package: the original `url` and the `path` in `theme-assets/`                              |

Each navigation block in the templates carries a `justflowsMenu` attribute
with the `key` of the menu it shows.

## Static export

An imported site can be [exported to static files](STATIC-EXPORT.md) like any
other. Forms and comments still need a running Justflows site to post to; set
`STATIC_EXPORT_ORIGIN_URL` (see
[Dynamic features](STATIC-EXPORT.md#dynamic-features)).

## API

`POST /api/import/wordpress`, administrator session, `multipart/form-data`:

| Field             | Value                                                  |
| ----------------- | ------------------------------------------------------ |
| `file`            | The `.xml` export (required, up to 50 MB), or a [Justflows Export plugin](#justflows-export-plugin) `.zip` (up to 2 GB) |
| `uploads`         | Optional `.zip` of `wp-content/uploads`; media comes from it instead of downloads |
| `dryRun`          | `true` to preview; default `false`                     |
| `importMedia`     | default `true`                                         |
| `keepStatus`      | default `false`                                        |
| `createRedirects` | default `false`                                        |
| `homePage`        | WordPress post id of the page to make the home page (from `homeCandidates`); default: keep the home page |
| `importDesign`    | default `false`; with a plugin package, apply its design (ignored for an `.xml` file or without **Design** on the plan) |

Flags accept `true`/`false`, `1`/`0` or `on`/`off`.

A dry run answers with the report straight away. A real import starts a
background job and answers `202`:

```json
{ "ok": true, "jobId": "4f0c…", "job": { "id": "4f0c…", "status": "running", "phase": "parsing", "done": 0, "total": 0, "progress": 1 } }
```

`409` with the running `jobId` means an import is already running for this site.
On a web-only process (`JF_PROCESS_ROLE=web`) the import is queued for a jobs
process on the same machine instead of running in the web process; see
[Background jobs](BACKGROUND-JOBS.md#wordpress-imports).

Job endpoints, administrator session:

| Request                           | What it does                                                        |
| --------------------------------- | ------------------------------------------------------------------- |
| `GET /api/import/jobs/current`    | The running import, or the latest finished one; `{ "job": null }` when there is none |
| `GET /api/import/jobs/:id`        | One job                                                             |
| `POST /api/import/jobs/:id/cancel` | Ask a running import to stop; `409` when it is not running         |
| `DELETE /api/import/jobs/:id`     | Remove a finished job and its report; `409` while it runs           |

A job has `status` (`running`, `done`, `failed` or `cancelled`), `phase`
(`parsing`, `terms`, `media`, `entries` or `redirects`), `done` and `total` for
that phase, and `progress` from 0 to 100. A failed job has `error`; `interrupted`
means the server stopped while it ran. A finished or cancelled job has `report`:

```json
{
  "dryRun": false,
  "statusMode": "draft",
  "found": { "posts": 12, "pages": 4, "attachments": 30, "categories": 5, "tags": 9, "menus": 2, "skipped": 1 },
  "created": { "posts": 12, "pages": 4, "media": 28, "categories": 5, "tags": 9, "menus": 2, "redirects": 0 },
  "published": 0,
  "alreadyImported": 0,
  "media": { "toImport": 30, "reused": 0, "fromArchive": 0, "failed": [{ "url": "https://old.example.com/wp-content/uploads/2023/05/menu.pdf", "error": "HTTP 404" }] },
  "unmapped": [{ "name": "elementor/widget", "count": 6 }],
  "skippedTypes": [{ "type": "wp_block", "count": 1 }],
  "homeCandidates": [{ "id": "7", "title": "Home", "slug": "home", "suggested": true }],
  "homePage": "Home",
  "warnings": [{ "code": "pageParents", "count": 2 }],
  "errors": []
}
```

`warnings[].code` is one of `passwordProtected`, `scheduled`, `pageParents`,
`mediaOff`, `redirectsDraftsOnly`, `redirectsFailed`, `termsFailed`,
`themeColors`, `menuItemsDropped`, `menusExisting` (with the menu names in
`detail`), `menusUnavailable`, `homePageMissing`, `homePageDraft`,
`classicTheme` (the header and footer must be rebuilt) or `designUnavailable`. `homeCandidates` lists the
published pages that `homePage` accepts; `suggested` marks one whose slug looks
like a home page. `homePage` in the report is the title of the page made (or,
on a dry run, to be made) the home page. `stopped`
is set when a quota ended the import early, and `cancelled` when it was
cancelled. The dry-run answer is the same report with `ok` and, for older
callers, `imported` (`posts`, `pages`, `skipped`).

`media.fromArchive` counts the files taken from (or, on a preview, found in)
the uploads .zip or the package's `uploads/` folder.

A plugin package adds `site` to the report: the WordPress theme, whether the
package holds the uploads folder, and how many theme images it brought. With
`importDesign`, `design` lists the changes made (or, on a preview, to be made):

```json
{
  "site": { "theme": "Twenty Twenty-Five", "blockTheme": true, "uploads": true, "themeAssets": 3 },
  "design": {
    "siteTitle": "Acme Studio",
    "tagline": "Design that ships",
    "logo": true,
    "favicon": true,
    "colors": { "--color-primary": "#d9480f", "--color-bg": "#fdf6ec", "--color-text": "#111111" },
    "fonts": ["Manrope"],
    "fontFiles": 1,
    "header": true,
    "footer": true,
    "headerMenu": "Main navigation",
    "footerMenu": "Footer 1"
  }
}
```

`blogPage` is the title of the page made (or to be made) the blog page, next
to `homePage`.

A file that is not `.xml` or `.zip`, or an `uploads` file that is not `.zip`,
answers `400`. A file that is not a WordPress export or has more than 50,000
items, a `.zip` that is not a readable package with `export.xml` and a
version 1 `site.json`, or an `uploads` file that cannot be read as a .zip,
answers `422`. A package with its own `uploads/` folder ignores the `uploads`
field.

Jobs are stored in the `import_jobs` table of the installation database, so
any server process can report on them. They are not part of site backups.
