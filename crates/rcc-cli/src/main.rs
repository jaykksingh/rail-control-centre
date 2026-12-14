//! `rcc`: command-line runner for Rail Control Centre.

mod server;

use std::path::PathBuf;
use std::process::ExitCode;

use rcc_sim::station::EventKind;
use rcc_sim::{demo_section, demo_timetable, RunConfig, Simulation};

const USAGE: &str = "\
Rail Control Centre

USAGE:
    rcc demo [--seed N] [--trains N] [--out FILE]
    rcc log  [--seed N] [--trains N]
    rcc serve [--port N] [--seed N] [--trains N] [--speed X] [--web DIR]

COMMANDS:
    demo    Run the demo section and write the replay as JSON
            (to FILE, or to stdout). Defaults: --seed 42 --trains 12
    log     Run the same section and print the station operator log:
            routes set, refused and released, and points moved
    serve   Run the section live and serve the web viewer and a JSON API
            on http://localhost:PORT. Defaults: --port 8080 --seed 42
            --trains 12 --speed 10 (times real time) --web web/dist
            (build the viewer with `npm run build` in web/)
    help    Show this message";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some(cmd @ ("demo" | "log")) => match run(cmd == "log", &args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("error: {e}");
                ExitCode::from(2)
            }
        },
        Some("serve") => match serve(&args[1..]) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("error: {e}");
                ExitCode::from(2)
            }
        },
        None | Some("help" | "--help" | "-h") => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("unknown command `{other}`\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

/// `web/dist` in the current directory, or else the one next to the build
/// directory this binary was built in (so `rcc serve` works from anywhere).
fn default_web_dir() -> PathBuf {
    let here = PathBuf::from("web/dist");
    if here.join("index.html").exists() {
        return here;
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.ancestors()
                .map(|a| a.join("web/dist"))
                .find(|d| d.join("index.html").exists())
        })
        .unwrap_or(here)
}

fn serve(args: &[String]) -> Result<(), String> {
    let mut config = server::Config {
        port: 8080,
        seed: 42,
        trains: 12,
        speed: 10.0,
        web_dir: default_web_dir(),
    };
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let value = it.next().ok_or_else(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--port" => config.port = value.parse().map_err(|e| format!("--port: {e}"))?,
            "--seed" => config.seed = value.parse().map_err(|e| format!("--seed: {e}"))?,
            "--trains" => config.trains = value.parse().map_err(|e| format!("--trains: {e}"))?,
            "--speed" => config.speed = value.parse().map_err(|e| format!("--speed: {e}"))?,
            "--web" => config.web_dir = PathBuf::from(value),
            other => return Err(format!("unknown option `{other}`")),
        }
    }
    if !(1..=200).contains(&config.trains) {
        return Err("--trains must be between 1 and 200".to_string());
    }
    server::serve(config)
}

fn run(log_only: bool, args: &[String]) -> Result<(), String> {
    let mut seed: u64 = 42;
    let mut trains: usize = 12;
    let mut out: Option<String> = None;

    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let value = it.next().ok_or_else(|| format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--seed" => seed = value.parse().map_err(|e| format!("--seed: {e}"))?,
            "--trains" => trains = value.parse().map_err(|e| format!("--trains: {e}"))?,
            "--out" => out = Some(value.clone()),
            other => return Err(format!("unknown option `{other}`")),
        }
    }
    if !(1..=200).contains(&trains) {
        return Err("--trains must be between 1 and 200".to_string());
    }

    let timetable = demo_timetable(seed, trains);
    let report = Simulation::new(demo_section(), RunConfig::default(), timetable).run();
    if log_only {
        for line in report.operator_log() {
            println!("{line}");
        }
    } else {
        let json = serde_json::to_string(&report).map_err(|e| e.to_string())?;
        match &out {
            Some(path) => std::fs::write(path, json).map_err(|e| format!("{path}: {e}"))?,
            None => println!("{json}"),
        }
    }

    let arrived = report
        .trains
        .iter()
        .filter(|t| t.arrived_s.is_some())
        .count();
    let count = |kind: EventKind| report.events.iter().filter(|e| e.kind == kind).count();
    eprintln!(
        "seed {seed}: {arrived}/{trains} trains through in {:.1} min, \
         SPADs {}, max trains per block {}, routes set {}, refused {}, \
         conflicting routes set together {}, checksum {}",
        report.end_time_s / 60.0,
        report.spads,
        report.max_block_occupancy,
        count(EventKind::RouteSet),
        count(EventKind::RouteRefused),
        report.route_conflicts,
        report.checksum,
    );
    Ok(())
}
