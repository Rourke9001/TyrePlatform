package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

type unitPage struct {
	h                    http.Handler
	tenant, person, unit string
}

type details map[string]any

func (p unitPage) shows(t *testing.T) details {
	t.Helper()
	rec := get(t, p.h, "/api/vehicles/"+p.unit, p.tenant, p.person)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	return shownIn(t, rec.Body.Bytes())
}

func shownIn(t *testing.T, unit []byte) details {
	t.Helper()
	var shown details
	require.NoError(t, json.Unmarshal(unit, &shown))
	for field, value := range shown {
		if value == nil {
			shown[field] = ""
		}
	}
	return shown
}

func (p unitPage) sends(t *testing.T, edit, page details) *httptest.ResponseRecorder {
	t.Helper()
	seen := details{}
	for field := range edit {
		seen[field] = page[field]
	}
	body := maps.Clone(edit)
	body["seen"] = seen
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	return patch(t, p.h, "/api/vehicles/"+p.unit, p.tenant, p.person, string(raw))
}

func (p unitPage) saves(t *testing.T, edit, page details) details {
	t.Helper()
	rec := p.sends(t, edit, page)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	return shownIn(t, rec.Body.Bytes())
}

func (p unitPage) creates(t *testing.T, ctx context.Context, admin *pgx.Conn, like uuid.UUID, fleetNumber string, depot uuid.UUID) *httptest.ResponseRecorder {
	t.Helper()
	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE id = $1`, like).Scan(&configID))
	body := fmt.Sprintf(`{"fleetNumber":%q,"configurationId":%q,"unitKind":"HORSE","homeDepotId":%q}`,
		fleetNumber, configID, depot)
	return post(t, p.h, "/api/vehicles", p.tenant, p.person, body)
}

type overtaken struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Detail  struct {
		Changed []string        `json:"changed"`
		Unit    json.RawMessage `json:"unit"`
	} `json:"detail"`
}

func requireOvertaken(t *testing.T, rec *httptest.ResponseRecorder) (changed []string, now details) {
	t.Helper()
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	var body overtaken
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, "unit_changed", body.Code)
	require.Contains(t, body.Message, "nothing was saved")
	return body.Detail.Changed, shownIn(t, body.Detail.Unit)
}

func plantUnitPages(t *testing.T, ctx context.Context, label string) (mine, colleague unitPage, f unitFixture, s *store.Store, admin *pgx.Conn) {
	t.Helper()
	s, admin = testStore(t, ctx)
	f = plantUnitFixture(t, ctx, admin, label)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	page := func() unitPage {
		person := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
		return unitPage{h: h, tenant: f.Tenant.String(), person: person.String(), unit: f.Horse.String()}
	}
	return page(), page(), f, s, admin
}

func countUnitEntries(t *testing.T, ctx context.Context, admin *pgx.Conn, unit uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.audit_log WHERE entity_id = $1`, unit).Scan(&n))
	return n
}

func TestAnEditFromAnOldPageReplacesNothingThatSomebodyElseWrote(t *testing.T) {
	ctx := context.Background()
	mine, colleague, f, _, admin := plantUnitPages(t, ctx, "old-page")
	depots := []uuid.UUID{
		plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true),
		plantNamed(t, ctx, admin, "depot", f.Tenant, "Isando", true),
		plantNamed(t, ctx, admin, "depot", f.Tenant, "Durban", true),
	}
	groups := []uuid.UUID{
		plantNamed(t, ctx, admin, "operating_group", f.Tenant, "Eastern", true),
		plantNamed(t, ctx, admin, "operating_group", f.Tenant, "Northern", true),
		plantNamed(t, ctx, admin, "operating_group", f.Tenant, "Coastal", true),
	}

	for _, tc := range []struct{ field, before, theirs, mine string }{
		{"fleetNumber", "OLD-1", "OLD-2", "OLD-3"},
		{"registration", "CA 1", "CA 2", "CA 3"},
		{"description", "Long haul", "Brakes fail, do not send out", "Long haul, Durban"},
		{"bodyType", "Tautliner", "Flat deck", "Tanker"},
		{"unitDescriptor", "Horse A", "Horse B", "Horse C"},
		{"homeDepotId", depots[0].String(), depots[1].String(), depots[2].String()},
		{"operatingGroupId", groups[0].String(), groups[1].String(), groups[2].String()},
	} {
		for _, edit := range []struct{ what, sent string }{{"another value", tc.mine}, {"an empty box", ""}} {
			if tc.field == "fleetNumber" && edit.sent == "" {
				continue
			}
			t.Run(tc.field+", "+edit.what, func(t *testing.T) {
				colleague.saves(t, details{tc.field: tc.before}, colleague.shows(t))
				old := mine.shows(t)
				colleague.saves(t, details{tc.field: tc.theirs}, colleague.shows(t))
				before, entries := mine.shows(t), countUnitEntries(t, ctx, admin, f.Horse)

				also := "registration"
				if tc.field == also {
					also = "description"
				}
				changed, now := requireOvertaken(t,
					mine.sends(t, details{tc.field: edit.sent, also: "sent beside it"}, old))
				require.Equal(t, []string{tc.field}, changed, "the answer names the field that somebody changed, and no other")
				require.Equal(t, tc.theirs, now[tc.field], "the answer carries what stands there now")
				require.Equal(t, before, mine.shows(t), "a refused edit saves nothing, also not the field that nobody changed")
				require.Equal(t, entries, countUnitEntries(t, ctx, admin, f.Horse), "a refused edit files no entry")

				saved := mine.saves(t, details{tc.field: edit.sent}, now)
				require.Equal(t, edit.sent, saved[tc.field], "whoever was shown the newer words may replace them")
			})
		}
	}

	t.Run("a box that is still filled, sent from a page that showed it empty", func(t *testing.T) {
		colleague.saves(t, details{"bodyType": ""}, colleague.shows(t))
		old := mine.shows(t)
		colleague.saves(t, details{"bodyType": "Tipper"}, colleague.shows(t))
		changed, now := requireOvertaken(t, mine.sends(t, details{"bodyType": "Tanker"}, old))
		require.Equal(t, []string{"bodyType"}, changed)
		require.Equal(t, "Tipper", now["bodyType"])
	})

	t.Run("every field that somebody changed is named", func(t *testing.T) {
		old := mine.shows(t)
		colleague.saves(t, details{"registration": "ND 7", "description": "In the workshop"}, colleague.shows(t))
		changed, _ := requireOvertaken(t, mine.sends(t,
			details{"registration": "ND 8", "description": "On the road", "bodyType": "Tanker"}, old))
		require.Equal(t, []string{"registration", "description"}, changed)
	})
}

func TestAnEditStandsWhenNobodyChangedTheSameField(t *testing.T) {
	ctx := context.Background()
	mine, colleague, f, _, admin := plantUnitPages(t, ctx, "own-field")

	t.Run("a colleague changed another field", func(t *testing.T) {
		old := mine.shows(t)
		colleague.saves(t, details{"registration": "CA 2"}, colleague.shows(t))
		saved := mine.saves(t, details{"description": "Long haul"}, old)
		require.Equal(t, "Long haul", saved["description"])
		require.Equal(t, "CA 2", saved["registration"])
	})

	t.Run("a repeat after a lost answer", func(t *testing.T) {
		old, edit := mine.shows(t), details{"description": "Short haul", "bodyType": "Tanker", "tags": []string{"night"}}
		first := mine.saves(t, edit, old)
		entries := countUnitEntries(t, ctx, admin, f.Horse)
		require.Equal(t, first, mine.saves(t, edit, old))
		require.Equal(t, entries, countUnitEntries(t, ctx, admin, f.Horse), "a repeat changes nothing, so it files no entry")
	})

	t.Run("a repeat after a lost answer and a colleague's change is refused", func(t *testing.T) {
		old := mine.shows(t)
		mine.saves(t, details{"description": "First try"}, old)
		colleague.saves(t, details{"description": "Theirs"}, colleague.shows(t))
		_, now := requireOvertaken(t, mine.sends(t, details{"description": "First try"}, old))
		require.Equal(t, "Theirs", now["description"])
	})

	t.Run("two people wrote the same", func(t *testing.T) {
		old := mine.shows(t)
		colleague.saves(t, details{"description": "Workshop"}, colleague.shows(t))
		require.Equal(t, "Workshop", mine.saves(t, details{"description": "Workshop"}, old)["description"])
	})

	t.Run("spaces around the stored words are no change", func(t *testing.T) {
		_, err := admin.Exec(ctx, `UPDATE app.vehicle SET description = '  From a sheet ' WHERE id = $1`, f.Horse)
		require.NoError(t, err)
		require.Equal(t, "Typed", mine.saves(t, details{"description": "Typed"}, mine.shows(t))["description"])
		require.Equal(t, "Again", mine.saves(t, details{"description": "Again"}, details{"description": " Typed "})["description"])
	})
}

func TestTagsOfTwoPeopleAreMerged(t *testing.T) {
	ctx := context.Background()
	mine, colleague, _, _, _ := plantUnitPages(t, ctx, "merged-tags")

	for _, tc := range []struct {
		what                       string
		before, theirs, sent, want []string
	}{
		{"both add one", []string{"night"}, []string{"night", "hazmat"}, []string{"night", "coast"}, []string{"coast", "hazmat", "night"}},
		{"both add the same", []string{"night"}, []string{"night", "coast"}, []string{"night", "coast"}, []string{"coast", "night"}},
		{"one adds, one takes off", []string{"night"}, []string{"night", "hazmat"}, []string{}, []string{"hazmat"}},
		{"both take the same off", []string{"night", "coast"}, []string{"night"}, []string{"night"}, []string{"night"}},
		{"one takes off what the other left alone", []string{"night", "coast"}, []string{"night"}, []string{"night", "coast", "reefer"}, []string{"night", "reefer"}},
		{"one empties the box, one adds", []string{"night"}, []string{}, []string{"night", "reefer"}, []string{"reefer"}},
	} {
		t.Run(tc.what, func(t *testing.T) {
			colleague.saves(t, details{"tags": tc.before}, colleague.shows(t))
			old := mine.shows(t)
			colleague.saves(t, details{"tags": tc.theirs}, colleague.shows(t))
			saved := mine.saves(t, details{"tags": tc.sent}, old)
			require.ElementsMatch(t, tc.want, saved["tags"])
			require.ElementsMatch(t, tc.want, mine.shows(t)["tags"])
		})
	}

	t.Run("the most and the longest tags there may be, and one of them taken off", func(t *testing.T) {
		tags := make([]string, 50)
		for i := range tags {
			tags[i] = fmt.Sprintf("%02d%s", i, strings.Repeat("\U0001F69A", 198))
		}
		longest := strings.Repeat("\U0001F69A", 200)
		words := details{"fleetNumber": longest, "registration": longest, "description": longest, "bodyType": longest, "unitDescriptor": longest}
		mine.saves(t, words, mine.shows(t))
		mine.saves(t, details{"tags": tags}, mine.shows(t))
		edit := maps.Clone(words)
		edit["tags"] = tags[1:]
		require.ElementsMatch(t, tags[1:], mine.saves(t, edit, mine.shows(t))["tags"])
	})

	t.Run("two people together stay under the limit", func(t *testing.T) {
		named := func(prefix string, n int) []string {
			names := make([]string, n)
			for i := range names {
				names[i] = fmt.Sprintf("%s-%02d", prefix, i)
			}
			return names
		}
		colleague.saves(t, details{"tags": []string{}}, colleague.shows(t))
		old := mine.shows(t)
		colleague.saves(t, details{"tags": named("theirs", 30)}, colleague.shows(t))
		rec := mine.sends(t, details{"tags": named("mine", 30)}, old)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), "50")
		require.Len(t, mine.shows(t)["tags"], 30, "a refused edit changes no tag")
	})
}

func TestAnEditThatDoesNotSayWhatItReplacesIsRefused(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "no-seen")
	depot := plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true)
	group := plantNamed(t, ctx, admin, "operating_group", f.Tenant, "Eastern", true)
	path, before := "/api/vehicles/"+mine.unit, mine.shows(t)

	edits := details{
		"fleetNumber": "NEW-1", "registration": "CA 1", "description": "x", "bodyType": "x", "unitDescriptor": "x",
		"homeDepotId": depot.String(), "operatingGroupId": group.String(), "tags": []string{"night"},
	}
	for field, value := range edits {
		others := maps.Clone(before)
		maps.DeleteFunc(others, func(name string, _ any) bool { return name == field || edits[name] == nil })
		for _, tc := range []struct {
			what string
			body details
		}{
			{"nothing seen", details{field: value}},
			{"null", details{field: value, "seen": nil}},
			{"every other field seen", details{field: value, "seen": others}},
			{"the field seen as null", details{field: value, "seen": details{field: nil}}},
		} {
			t.Run(field+", "+tc.what, func(t *testing.T) {
				raw, err := json.Marshal(tc.body)
				require.NoError(t, err)
				rec := patch(t, mine.h, path, mine.tenant, mine.person, string(raw))
				require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, "invalid_submission", ref.Code, "a page from before the update shows the words of this code")
				require.Contains(t, ref.Message, "Nothing was saved")
				require.Contains(t, ref.Message, "load the page again")
				require.Contains(t, ref.Message, "wait a few minutes",
					"the web is released after the API, so for a while a loaded page is an old one too")
				require.Equal(t, before, mine.shows(t))
			})
		}
	}
}

func TestAnEditThatWaitsForAnotherSeesWhatItWrote(t *testing.T) {
	ctx := context.Background()
	mine, colleague, f, s, admin := plantUnitPages(t, ctx, "edit-race")
	them := store.ActorKey{TenantID: f.Tenant, UserID: uuid.MustParse(colleague.person)}

	whileTheyHold := func(t *testing.T, edit, page details, writes func(tx pgx.Tx) error) *httptest.ResponseRecorder {
		t.Helper()
		var answer *httptest.ResponseRecorder
		require.NoError(t, runWhileWriterHolds(t, ctx, s, admin, them, writerRace{
			first:  writes,
			second: func() error { answer = mine.sends(t, edit, page); return nil },
		}))
		return answer
	}

	t.Run("their words are not replaced", func(t *testing.T) {
		mine.saves(t, details{"description": "Long haul"}, mine.shows(t))
		changed, now := requireOvertaken(t, whileTheyHold(t,
			details{"description": "Long haul, Durban"}, mine.shows(t), func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE app.vehicle SET description = 'Brakes fail' WHERE id = $1`, f.Horse)
				return err
			}))
		require.Equal(t, []string{"description"}, changed)
		require.Equal(t, "Brakes fail", now["description"])
		require.Equal(t, "Brakes fail", mine.shows(t)["description"])
	})

	t.Run("their tag stays", func(t *testing.T) {
		mine.saves(t, details{"tags": []string{"night"}}, mine.shows(t))
		rec := whileTheyHold(t, details{"tags": []string{"night", "coast"}}, mine.shows(t), func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE app.vehicle SET fleet_number = fleet_number WHERE id = $1`, f.Horse)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx,
				`WITH tag AS (INSERT INTO app.vehicle_tag (tenant_id, name) VALUES ($1, 'hazmat') RETURNING id)
				 INSERT INTO app.vehicle_tag_map (tenant_id, vehicle_id, tag_id) SELECT $1, $2, id FROM tag`, f.Tenant, f.Horse)
			return err
		})
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.ElementsMatch(t, []string{"night", "coast", "hazmat"}, mine.shows(t)["tags"])
	})
}

func TestAnEditShowsNoWordsOfAUnitThatItsWriterMayNotSee(t *testing.T) {
	ctx := context.Background()
	mine, colleague, f, s, admin := plantUnitPages(t, ctx, "edit-scope")
	home := plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true)
	away := plantNamed(t, ctx, admin, "depot", f.Tenant, "Isando", true)
	manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, manager, home)
	theirs := mine
	theirs.person = manager.String()
	mine.saves(t, details{"description": "Secret words", "homeDepotId": home.String()}, mine.shows(t))
	old := details{"description": "what it said long ago"}

	refusedAsMissing := func(t *testing.T, rec *httptest.ResponseRecorder) {
		t.Helper()
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		require.NotContains(t, rec.Body.String(), "Secret words")
		require.Equal(t, "Secret words", mine.shows(t)["description"])
	}

	t.Run("the control: the manager of its depot is shown them", func(t *testing.T) {
		_, now := requireOvertaken(t, theirs.sends(t, details{"description": "x"}, old))
		require.Equal(t, "Secret words", now["description"])
	})

	t.Run("another fleet", func(t *testing.T) {
		stranger, _, _, _, _ := plantUnitPages(t, ctx, "edit-scope-b")
		stranger.unit = mine.unit
		refusedAsMissing(t, stranger.sends(t, details{"description": "x"}, old))
	})

	t.Run("a unit that leaves the manager's depots while the edit waits", func(t *testing.T) {
		page := theirs.shows(t)
		var rec *httptest.ResponseRecorder
		key := store.ActorKey{TenantID: f.Tenant, UserID: uuid.MustParse(colleague.person)}
		require.NoError(t, runWhileWriterHolds(t, ctx, s, admin, key, writerRace{
			first: func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, f.Horse, away)
				return err
			},
			second: func() error { rec = theirs.sends(t, details{"description": "x"}, page); return nil },
		}))
		refusedAsMissing(t, rec)
	})

	t.Run("another depot", func(t *testing.T) {
		refusedAsMissing(t, theirs.sends(t, details{"description": "x"}, old))
	})

	t.Run("another depot, while somebody holds the unit", func(t *testing.T) {
		held, err := admin.Begin(ctx)
		require.NoError(t, err)
		defer func() { _ = held.Rollback(ctx) }()
		_, err = held.Exec(ctx, `SELECT FROM app.vehicle WHERE id = $1 FOR UPDATE`, f.Horse)
		require.NoError(t, err)
		refusedAsMissing(t, theirs.sends(t, details{"description": "x"}, old))
	})

	t.Run("a unit that comes into the manager's depots after the edit tried to lock it", func(t *testing.T) {
		_, err := admin.Exec(ctx, `SET lock_timeout = '5s'`)
		require.NoError(t, err)
		moves := 0
		theirs.h = httpapi.New(storeThatStopsAfterLocking(t, ctx, func() {
			moves++
			_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, f.Horse, home)
			require.NoError(t, err)
		}), httpapi.HeaderActorResolver{})
		refusedAsMissing(t, theirs.sends(t, details{"description": "x"}, mine.shows(t)))
		require.Equal(t, 1, moves)
		require.Equal(t, home.String(), mine.shows(t)["homeDepotId"])
	})
}

func TestAUnitReadNamesItsHomeDepotAlsoWhenThatIsClosed(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "depot-name")
	require.Contains(t, get(t, mine.h, "/api/vehicles/"+mine.unit, mine.tenant, mine.person).Body.String(),
		`"homeDepotName":null`)

	depot := plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true)
	require.Equal(t, "Alrode", mine.saves(t, details{"homeDepotId": depot.String()}, mine.shows(t))["homeDepotName"])

	_, err := admin.Exec(ctx, `UPDATE app.depot SET active = false WHERE id = $1`, depot)
	require.NoError(t, err)
	require.Equal(t, "Alrode", mine.shows(t)["homeDepotName"])
}

func TestAClosedPlaceIsKeptAndNeverChosen(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "closed-place")
	for _, tc := range []struct{ field, named, table, kind string }{
		{"homeDepotId", "homeDepotName", "depot", "depot or store"},
		{"operatingGroupId", "operatingGroupName", "operating_group", "operating group"},
	} {
		open := plantNamed(t, ctx, admin, tc.table, f.Tenant, "Open "+tc.table, true).String()
		closed := plantNamed(t, ctx, admin, tc.table, f.Tenant, "Isando "+tc.table, false).String()

		t.Run(tc.field+", a new choice", func(t *testing.T) {
			before := mine.shows(t)
			rec := mine.sends(t, details{tc.field: closed, "description": "sent beside it"}, before)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{
				Code: "invalid_submission", Message: "Isando " + tc.table + " is not an active " + tc.kind,
			}, ref)
			require.Equal(t, before, mine.shows(t), "a refused edit saves nothing")
		})

		t.Run(tc.field+", the unit's own", func(t *testing.T) {
			mine.saves(t, details{tc.field: open}, mine.shows(t))
			_, err := admin.Exec(ctx, `UPDATE app.`+tc.table+` SET active = false WHERE id = $1`, open)
			require.NoError(t, err)
			page := mine.shows(t)
			require.Equal(t, open, mine.saves(t, details{"description": "another field"}, page)[tc.field])
			kept := mine.saves(t, details{tc.field: open}, details{tc.field: ""})
			require.Equal(t, "Open "+tc.table, kept[tc.named], "a repeat after a lost answer is no new choice")
			require.Empty(t, mine.saves(t, details{tc.field: ""}, page)[tc.field])
			require.Equal(t, http.StatusUnprocessableEntity, mine.sends(t, details{tc.field: open}, mine.shows(t)).Code,
				"a unit that left it does not go back to it")
		})
	}
}

func TestAUnitIsGivenADepotOrAStoreAndNoOtherKind(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "depot-kind")
	for _, kind := range []string{"DEPOT", "STORE"} {
		depot, name := plantDepotOfType(t, ctx, admin, f.Tenant, kind)
		saved := mine.saves(t, details{"homeDepotId": depot.String()}, mine.shows(t))
		require.Equal(t, name, saved["homeDepotName"])
	}
	for _, kind := range []string{"RETREADER", "BREAKDOWN_SUPPLIER"} {
		t.Run(kind, func(t *testing.T) {
			depot, name := plantDepotOfType(t, ctx, admin, f.Tenant, kind)
			before := mine.shows(t)
			rec := mine.sends(t, details{"homeDepotId": depot.String(), "description": "sent beside it"}, before)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), name+" is not an active depot or store")
			require.Equal(t, before, mine.shows(t), "a refused edit saves nothing")

			rec = mine.creates(t, ctx, admin, f.Horse, "NEW-"+kind, depot)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), name+" is not an active depot or store")

			_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depot, f.Horse)
			require.NoError(t, err)
			kept := mine.saves(t, details{"description": "another field of " + kind}, mine.shows(t))
			require.Equal(t, name, kept["homeDepotName"], "the unit's own stays until somebody chooses another")
			require.Empty(t, mine.saves(t, details{"homeDepotId": ""}, mine.shows(t))["homeDepotId"])
			require.Equal(t, http.StatusUnprocessableEntity,
				mine.sends(t, details{"homeDepotId": depot.String()}, mine.shows(t)).Code, "a unit that left it does not go back to it")
		})
	}
}

func TestANewUnitIsNotGivenAClosedDepot(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "closed-new-unit")
	rec := mine.creates(t, ctx, admin, f.Horse, "NEW-1", plantNamed(t, ctx, admin, "depot", f.Tenant, "Isando", false))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "Isando is not an active depot or store")
	rec = mine.creates(t, ctx, admin, f.Horse, "NEW-1", plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true))
	require.Equal(t, http.StatusCreated, rec.Code, "the refused unit was not made: "+rec.Body.String())
}

func TestANewUnitIsNotGivenAClosedAxleLayout(t *testing.T) {
	ctx := context.Background()
	mine, _, f, _, admin := plantUnitPages(t, ctx, "closed-layout")
	depot := plantNamed(t, ctx, admin, "depot", f.Tenant, "Alrode", true)
	setActive := `UPDATE app.axle_configuration SET active = $1, name = 'Horse 4x2'
	  WHERE id = (SELECT configuration_id FROM app.vehicle WHERE id = $2)`

	_, err := admin.Exec(ctx, setActive, false, f.Horse)
	require.NoError(t, err)
	rec := mine.creates(t, ctx, admin, f.Horse, "NEW-1", depot)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "Horse 4x2 is not an active axle layout")
	mine.saves(t, details{"description": "a unit that has it already"}, mine.shows(t))

	_, err = admin.Exec(ctx, setActive, true, f.Horse)
	require.NoError(t, err)
	rec = mine.creates(t, ctx, admin, f.Horse, "NEW-1", depot)
	require.Equal(t, http.StatusCreated, rec.Code, "the refused unit was not made: "+rec.Body.String())
}
