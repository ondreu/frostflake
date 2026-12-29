//! The results the app shows as examples (packages/ui/src/template-variables.ts)
//! and the ones the core writes are the same.

use pkm_template::{LocalTime, Place, Vars, render_with_cursor, set_place};

#[test]
fn every_variable_gives_what_the_app_shows() {
    let file: serde_json::Value = serde_json::from_str(include_str!("variables.json")).unwrap();
    let text = |key: &str| file[key].as_str().unwrap();
    set_place(Place {
        platform: text("platform").into(),
        device: text("device").into(),
    });
    let mut count = 0;
    for case in file["cases"].as_array().unwrap() {
        let now: Vec<u64> = case["now"]
            .as_array()
            .unwrap()
            .iter()
            .map(|number| number.as_u64().unwrap())
            .collect();
        let vars = Vars::new(
            text("title"),
            text("type"),
            LocalTime {
                year: now[0] as u16,
                month: now[1] as u8,
                day: now[2] as u8,
                hour: now[3] as u8,
                minute: now[4] as u8,
            },
        );
        for (pattern, wanted) in case["results"].as_object().unwrap() {
            let got = render_with_cursor(pattern, &vars, str::to_owned).unwrap();
            assert_eq!(got.text, wanted.as_str().unwrap(), "{pattern} at {now:?}");
            count += 1;
        }
    }
    assert!(count > 40);
}
