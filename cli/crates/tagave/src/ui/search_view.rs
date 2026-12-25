//! Search: a field, then the same list as `tagave search` and the pick list.
//! Typed keys are text, `q` too, until Enter.

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use unicode_segmentation::UnicodeSegmentation;

use super::app::{App, Page};
use super::draw::{Drawn, put};
use crate::out::clean;
use crate::pick::{self, columns};
use tagave_proto::Kind;

pub fn draw(app: &App, area: Rect, buf: &mut Buffer) -> Drawn {
    let theme = &app.theme;
    let search = &app.search;
    if area.height == 0 || area.width < 3 {
        return Drawn::default();
    }
    // the end of a long query, where the typing is
    let (prefix, field) = if let Some(name) = &search.name {
        ("Name: ", name.as_str())
    } else {
        match &search.page {
            Page::Search => ("/ ", search.text.as_str()),
            Page::Contents(item) => ("", item.title.as_str()),
            Page::Playlists => ("", "Playlists"),
            Page::AddTo(item) => ("Add to playlist: ", item.title.as_str()),
        }
    };
    let room = usize::from(area.width).saturating_sub(columns(prefix) + 1);
    let text = clean(field);
    let mut rest = text.graphemes(true);
    while columns(rest.as_str()) > room {
        rest.next();
    }
    let shown = rest.as_str();
    put(
        buf,
        area.x,
        area.y,
        area.width,
        &vec![
            (prefix.into(), theme.accent()),
            (shown.into(), theme.text()),
        ],
    );
    let cursor = (search.typing || search.name.is_some()).then(|| {
        (
            area.x + (columns(prefix) + columns(shown)).min(usize::from(area.width - 1)) as u16,
            area.y,
        )
    });
    if area.height > 1 && search.page == Page::Search {
        let kind = match search.kind {
            None => "All",
            Some(Kind::Album) => "Albums",
            Some(Kind::Artist) => "Artists",
            Some(Kind::Track) => "Tracks",
            Some(Kind::Playlist) => "Playlists",
        };
        put(
            buf,
            area.x,
            area.y + 1,
            area.width,
            &vec![(format!("Type: {kind}"), theme.dim())],
        );
    }
    let below = |row: u16| area.y + row < area.y + area.height;
    if (search.waiting || search.saving) && below(2) {
        put(
            buf,
            area.x,
            area.y + 2,
            area.width,
            &vec![("waiting…".into(), theme.dim())],
        );
    } else if let Some(results) = &search.results
        && below(2)
    {
        if results.is_empty() {
            put(
                buf,
                area.x,
                area.y + 2,
                area.width,
                &vec![(
                    match &search.page {
                        Page::Search => "No match",
                        Page::Playlists | Page::AddTo(_) => "No playlists",
                        Page::Contents(_) => "No items",
                    }
                    .into(),
                    theme.dim(),
                )],
            );
        }
        let room = usize::from(area.height.saturating_sub(2));
        let start = (search.at + 1).saturating_sub(room).min(results.len());
        let end = (start + room).min(results.len());
        let lines = pick::list(&results[start..end], Some(area.width));
        for (row, line) in lines.iter().enumerate() {
            let y = area.y + 2 + row as u16;
            put(
                buf,
                area.x,
                y,
                area.width,
                &vec![(line.clone(), theme.text())],
            );
            if !search.typing && row + start == search.at {
                buf.set_style(
                    Rect {
                        y,
                        height: 1,
                        ..area
                    },
                    theme.marked(),
                );
            }
        }
    }
    Drawn { cursor, art: None }
}
