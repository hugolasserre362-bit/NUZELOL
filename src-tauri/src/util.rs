//! Petits utilitaires pour manipuler les données JSON comme le faisait la version JavaScript.
//! Les runs restent des documents JSON libres : elles sont partagées telles quelles avec
//! Supabase (mode coop) et doivent rester compatibles avec la sauvegarde existante.
use rand::Rng;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

pub type R<T> = Result<T, String>;

#[macro_export]
macro_rules! bail {
    ($($t:tt)*) => { return Err(format!($($t)*)) };
}

/// Horodatage en millisecondes (équivalent de Date.now()).
pub fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

/// Nombre JSON propre : entier quand c'est possible (1 et non 1.0).
pub fn num(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9.0e15 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
    }
}

/// Valeur numérique avec la coercition JS la plus courante (null/absent → 0).
pub fn n(v: &Value) -> f64 {
    match v {
        Value::Number(x) => x.as_f64().unwrap_or(0.0),
        Value::Bool(b) => *b as i32 as f64,
        Value::String(s) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    }
}

pub fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

/// Équivalent du test de vérité JavaScript.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(x) => x.as_f64().map_or(false, |f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Égalité stricte façon JS (=== ; les nombres sont comparés par valeur).
pub fn jeq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

/// Fusion superficielle `{ ...base, ...patch }`.
pub fn merge(base: &Value, patch: &Value) -> Value {
    let mut out = base.as_object().cloned().unwrap_or_default();
    if let Some(p) = patch.as_object() {
        for (k, v) in p {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}

pub fn arr_mut(v: &mut Value) -> &mut Vec<Value> {
    if !v.is_array() {
        *v = Value::Array(vec![]);
    }
    v.as_array_mut().unwrap()
}

fn base36(mut x: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if x == 0 {
        return "0".into();
    }
    let mut out = vec![];
    while x > 0 {
        out.push(D[(x % 36) as usize]);
        x /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// Identifiant court, même format que la version JS.
pub fn uid() -> String {
    let mut rng = rand::thread_rng();
    let a: String = (0..8).map(|_| base36(rng.gen_range(0..36))).collect();
    a + &base36(now() as u64)
}

pub fn random() -> f64 {
    rand::thread_rng().gen::<f64>()
}

/// Math.round de JS (arrondi .5 vers +∞).
pub fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}
