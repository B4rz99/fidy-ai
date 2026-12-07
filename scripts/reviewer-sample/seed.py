"""Seed synthetic sample Transactions for the directory reviewer User.

Operator tooling only; never part of a production request path. Requires a CLI
login approved by the reviewer User with read,write scopes. Each run is
additive: it records another copy of the sample week.
"""
import json
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
CLI = ["bun", str(ROOT / "apps" / "cli" / "src" / "main.ts")]
BOGOTA = timezone(timedelta(hours=-5))

SAMPLE = [
    {"days_ago": 20, "direction": "inflow", "amount": "3500000", "counterparty": "Empresa Ejemplo S.A.S.", "notes": "nómina"},
    {"days_ago": 19, "direction": "outflow", "amount": "182400", "counterparty": "Mercado Ejemplo", "notes": "mercado semanal"},
    {"days_ago": 18, "direction": "outflow", "amount": "210000", "notes": "servicios públicos"},
    {"days_ago": 16, "direction": "outflow", "amount": "25000", "notes": "almuerzo"},
    {"days_ago": 15, "direction": "outflow", "amount": "3200", "notes": "bus"},
    {"days_ago": 14, "direction": "outflow", "amount": "24900", "counterparty": "Streaming Ejemplo", "notes": "suscripción"},
    {"days_ago": 12, "direction": "outflow", "amount": "165000", "counterparty": "Mercado Ejemplo", "notes": "mercado semanal"},
    {"days_ago": 11, "direction": "outflow", "amount": "28500", "notes": "almuerzo"},
    {"days_ago": 9, "direction": "outflow", "amount": "3200", "notes": "bus"},
    {"days_ago": 7, "direction": "outflow", "amount": "42000", "counterparty": "Cine Ejemplo", "notes": "cine"},
    {"days_ago": 4, "direction": "outflow", "amount": "24000", "notes": "almuerzo"},
    {"days_ago": 2, "direction": "outflow", "amount": "171300", "counterparty": "Mercado Ejemplo", "notes": "mercado semanal"},
]


def payload(entry):
    moment = datetime.now(tz=BOGOTA) - timedelta(days=entry["days_ago"])
    occurred = moment.replace(hour=13, minute=0, second=0, microsecond=0)
    transaction = {
        "money": {"amount": entry["amount"], "currency": "COP"},
        "direction": entry["direction"],
        "occurredAt": occurred.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
    }
    if "counterparty" in entry:
        transaction["counterparty"] = entry["counterparty"]
    if "notes" in entry:
        transaction["notes"] = entry["notes"]
    return {"payload": transaction}


def main():
    failures = []
    with tempfile.TemporaryDirectory(prefix="fidy-reviewer-sample-") as temporary:
        for index, entry in enumerate(SAMPLE, start=1):
            input_path = Path(temporary) / f"transaction-{index}.json"
            input_path.write_text(json.dumps(payload(entry)))
            result = subprocess.run(
                CLI + ["transactions", "createTransaction", "--input", str(input_path), "--json"],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=120,
            )
            label = f"{entry['direction']} {entry['amount']} COP ({entry.get('notes', 'sin nota')})"
            if result.returncode != 0:
                failures.append(label)
                print(f"falló: {label}\n{result.stderr.strip()}", file=sys.stderr)
                break
            print(f"registrada {index}/{len(SAMPLE)}: {label}")
    if failures:
        print("La siembra quedó incompleta; consulta el estado antes de repetir.", file=sys.stderr)
        raise SystemExit(1)
    print(f"Muestra completa: {len(SAMPLE)} transacciones sintéticas registradas.")


if __name__ == "__main__":
    main()
