//! Navigation within search results and playlists. Keep only the pages on the
//! current path, so Back restores the highlight without another server call.
use super::{
    App, Command, FindArgs, Instant, ItemRef, KeyCode, KeyEvent, KeyModifiers, Search, To, View,
};
use tagave_proto::{BrowseArgs, Kind, PlaylistAddArgs, PlaylistCreateArgs};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    Search,
    Contents(ItemRef),
    Playlists,
    AddTo(ItemRef),
}

impl App {
    pub(super) fn reset_library(&mut self) {
        self.history.clear();
        let seq = self.search.seq + 1;
        self.search = Search {
            seq,
            ..Search::default()
        };
    }

    pub(super) fn selected(&self) -> Option<ItemRef> {
        self.search
            .results
            .as_ref()?
            .get(self.search.at)
            .map(ItemRef::from)
    }

    pub(super) fn show_page(&mut self, page: Page, remember: bool) {
        let next = Search {
            page,
            session: self.search.session.clone(),
            seq: self.search.seq,
            ..Search::default()
        };
        let old = std::mem::replace(&mut self.search, next);
        if remember {
            self.history.push(old);
        }
        self.view = View::Search;
        self.load_page();
    }

    pub(super) fn load_page(&mut self) {
        let item = match &self.search.page {
            Page::Contents(item) => Some(item.clone()),
            Page::Playlists | Page::AddTo(_) => None,
            Page::Search => return self.submit_search(),
        };
        self.search.clear();
        self.search.waiting = true;
        self.ask(
            To::Find(self.search.seq),
            Command::Browse(BrowseArgs {
                session: self.search.session.clone(),
                item,
            }),
        );
    }

    pub(super) fn library_back(&mut self) {
        let seq = self.search.seq + 1;
        if let Some(parent) = self.history.pop() {
            self.search = parent;
            self.search.seq = seq;
        } else {
            self.reset_library();
            self.view = View::Main;
        }
    }

    pub(super) fn select_row(&mut self, row: usize, now: Instant) {
        let Page::AddTo(item) = &self.search.page else {
            return self.play_result(row, now);
        };
        let Some(id) = self
            .search
            .results
            .as_ref()
            .and_then(|v| v.get(row))
            .and_then(|r| r.id.clone())
        else {
            return;
        };
        let Some(session) = self.search.session.clone() else {
            return;
        };
        let args = PlaylistAddArgs {
            session,
            playlist_id: id,
            item: item.clone(),
        };
        self.search.saving = true;
        self.ask(To::Saved(self.search.seq), Command::PlaylistAdd(args));
    }

    pub(super) fn open_selected(&mut self, now: Instant) {
        let Some(item) = self.selected() else {
            return;
        };
        if item.kind == Kind::Track || matches!(self.search.page, Page::AddTo(_)) {
            self.select_row(self.search.at, now);
        } else {
            self.show_page(Page::Contents(item), true);
        }
    }

    pub(super) fn cycle_filter(&mut self, back: bool) {
        const FILTERS: [Option<Kind>; 5] = [
            None,
            Some(Kind::Artist),
            Some(Kind::Album),
            Some(Kind::Track),
            Some(Kind::Playlist),
        ];
        let at = FILTERS
            .iter()
            .position(|k| k == &self.search.kind)
            .unwrap_or_default();
        let step = if back { FILTERS.len() - 1 } else { 1 };
        self.search.kind = FILTERS[(at + step) % FILTERS.len()];
    }

    pub(super) fn submit_search(&mut self) {
        let query: Vec<String> = self
            .search
            .text
            .split_whitespace()
            .map(String::from)
            .collect();
        if query.is_empty() {
            return;
        }
        self.search.clear();
        self.search.typing = false;
        self.search.waiting = true;
        self.ask(
            To::Find(self.search.seq),
            Command::Search(FindArgs {
                include_session: true,
                kind: self.search.kind,
                query,
            }),
        );
    }

    pub(super) fn name_key(&mut self, key: KeyEvent) {
        let Some(name) = self.search.name.as_mut() else {
            return;
        };
        match key.code {
            KeyCode::Esc => self.search.name = None,
            KeyCode::Backspace => {
                name.pop();
            }
            KeyCode::Enter if !name.trim().is_empty() => {
                let Some(session) = self.search.session.clone() else {
                    return;
                };
                let args = PlaylistCreateArgs {
                    session,
                    name: name.trim().into(),
                };
                self.search.saving = true;
                self.ask(To::Saved(self.search.seq), Command::PlaylistCreate(args));
            }
            KeyCode::Char(c)
                if !key
                    .modifiers
                    .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT)
                    && !c.is_control()
                    && name.encode_utf16().count() + c.len_utf16() <= 200 =>
            {
                name.push(c)
            }
            _ => {}
        }
    }
}
