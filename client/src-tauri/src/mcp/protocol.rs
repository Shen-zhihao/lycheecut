//! 剪辑契约与 JSON-RPC 消息处理。宿主请求不携带工作区身份、文件名或路径。
use super::{branding, headless};
use serde_json::{json, Value};
use std::time::Duration;

#[path = "desktop_grant.rs"]
mod desktop_grant;
#[cfg(test)]
use desktop_grant::INVALID;
pub(super) use desktop_grant::MAX_ID_BYTES;
pub use desktop_grant::{
    is_edit, status_result, status_wait, tool_result, tools, Grant, Selection, DENIED, MAX_BYTES,
    VERSION,
};
use desktop_grant::{tools_offset, tools_page};

#[derive(Default)]
pub struct Bridge {
    pub(super) fixed: bool,
    pub(super) headless: Option<headless::Session>,
    pub(super) host: Option<String>,
    ready: bool,
}

pub(super) enum Action {
    Response(Option<Value>),
    List(Value, usize),
    Initialize {
        host: String,
        response: Value,
    },
    Call {
        rpc_id: Value,
        name: String,
        arguments: Value,
        wait: Duration,
    },
    Cancel {
        request_id: Value,
    },
}

impl Bridge {
    #[cfg(test)]
    pub fn handle(
        &mut self,
        line: &[u8],
        mut desktop: impl FnMut(&str, Option<Value>) -> Option<Value>,
    ) -> Option<Value> {
        match self.prepare(line) {
            Action::Response(response) => response,
            Action::List(id, offset) => Some(Self::list_response(id, offset)),
            Action::Initialize { host, response } => {
                desktop(&host, None);
                Some(response)
            }
            Action::Call {
                rpc_id,
                name,
                arguments,
                ..
            } => {
                let host = self.host.as_deref()?;
                let result = desktop(host, Some(json!({"name":name,"arguments":arguments})))
                    .unwrap_or_else(|| disconnected_result(&name, &arguments));
                Some(Self::completion(rpc_id, result))
            }
            Action::Cancel { .. } => None,
        }
    }

    pub(super) fn prepare(&mut self, line: &[u8]) -> Action {
        let rpc = |id: Value, code: i32, message: &str| json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}});
        let Ok(request) = serde_json::from_slice::<Value>(line) else {
            return Action::Response(Some(rpc(Value::Null, -32700, "Parse error")));
        };
        let Some(method) = request["method"]
            .as_str()
            .filter(|_| request["jsonrpc"] == "2.0")
        else {
            return Action::Response(Some(rpc(Value::Null, -32600, "Invalid request")));
        };
        let params = &request["params"];
        let Some(id) = request.get("id") else {
            if method == "notifications/cancelled" {
                let Some(object) = params.as_object() else {
                    return Action::Response(None);
                };
                if object
                    .keys()
                    .any(|key| !matches!(key.as_str(), "requestId" | "reason"))
                    || object
                        .get("reason")
                        .is_some_and(|reason| !reason.is_string())
                {
                    return Action::Response(None);
                }
                let Some(request_id) = object.get("requestId") else {
                    return Action::Response(None);
                };
                if !(request_id.is_i64()
                    || request_id
                        .as_str()
                        .is_some_and(|value| value.len() <= MAX_ID_BYTES))
                {
                    return Action::Response(None);
                }
                return Action::Cancel {
                    request_id: request_id.clone(),
                };
            }
            if method == "notifications/initialized" && self.host.is_some() {
                self.ready = true;
            }
            return Action::Response(None);
        };
        if !(id.is_i64() || id.as_str().is_some_and(|s| s.len() <= MAX_ID_BYTES)) {
            return Action::Response(Some(rpc(Value::Null, -32600, "Invalid id")));
        }
        let error = |code, msg| Some(rpc(id.clone(), code, msg));
        match method {
            "initialize" if self.host.is_none() => {
                let Some(host) = params["clientInfo"]["name"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                else {
                    return Action::Response(error(-32602, "Invalid clientInfo"));
                };
                if !params["protocolVersion"].is_string()
                    || !params["capabilities"].is_object()
                    || !params["clientInfo"]["version"].is_string()
                {
                    return Action::Response(error(-32602, "Invalid initialization"));
                }
                self.host = Some(host.to_owned());
                let (server, instructions) = if self.headless.is_some() {
                    (headless::NAME, headless::INSTRUCTIONS.to_owned())
                } else {
                    (branding::server_name(), branding::instructions(self.fixed))
                };
                let server = if crate::agent_connections::current_route().is_some() {
                    branding::server_name()
                } else {
                    server
                };
                return Action::Initialize {
                    host: host.to_owned(),
                    response: json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "protocolVersion": desktop_grant::negotiated_version(&params["protocolVersion"]),
                            "capabilities": {"tools": {}},
                            "serverInfo": branding::server_info(server),
                            "instructions": instructions
                        }
                    }),
                };
            }
            "initialize" => return Action::Response(error(-32601, "Method not found")),
            "ping" => return Action::Response(Some(json!({"jsonrpc":"2.0","id":id,"result":{}}))),
            _ if !self.ready => return Action::Response(error(-32600, "Not initialized")),
            "tools/list" => {
                let offset = match tools_offset(params, self.catalog().len()) {
                    Ok(offset) => offset,
                    Err(message) => return Action::Response(error(-32602, message)),
                };
                if self.headless.is_some() {
                    return Action::Response(Some(Self::catalog_response(
                        id.clone(),
                        offset,
                        self.catalog(),
                    )));
                }
                return Action::List(id.clone(), offset);
            }
            "tools/call" => {
                let Some(name) = params["name"].as_str() else {
                    return Action::Response(error(-32602, "Invalid tool name"));
                };
                if !self.catalog().iter().any(|tool| tool["name"] == name) {
                    return Action::Response(error(-32602, "Unknown tool"));
                }
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                if !arguments.is_object() {
                    return Action::Response(error(-32602, "Invalid arguments"));
                }
                let wait = if self.headless.is_none() && name == "get_connection_status" {
                    match status_wait(&arguments) {
                        Ok(wait) => wait,
                        Err(code) => {
                            return Action::Response(Some(Self::completion(
                                id.clone(),
                                tool_result(Err(code)),
                            )))
                        }
                    }
                } else {
                    Duration::ZERO
                };
                if self.host.is_none() {
                    return Action::Response(error(-32600, "Not initialized"));
                }
                return Action::Call {
                    rpc_id: id.clone(),
                    name: name.to_owned(),
                    arguments,
                    wait,
                };
            }
            _ => return Action::Response(error(-32601, "Method not found")),
        }
    }

    fn catalog(&self) -> &'static [Value] {
        if self.headless.is_some() {
            headless::tools()
        } else {
            tools()
        }
    }

    pub(super) fn list_response(id: Value, offset: usize) -> Value {
        Self::catalog_response(id, offset, tools())
    }

    fn catalog_response(id: Value, offset: usize, catalog: &[Value]) -> Value {
        if let Some(page) = tools_page(catalog, offset) {
            return Self::completion(id, page);
        }
        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32603,"message":"Tool definition exceeds message limit"}})
    }

    pub(super) fn completion(id: Value, mut result: Value) -> Value {
        crate::agent_connections::scope_result(&mut result);
        let response = json!({"jsonrpc":"2.0","id":id.clone(),"result":result});
        if response.to_string().len() + 1 > MAX_BYTES {
            json!({"jsonrpc":"2.0","id":id,"result":tool_result(Err("result_too_large"))})
        } else {
            response
        }
    }
}

pub(super) fn disconnected_result(name: &str, arguments: &Value) -> Value {
    if name == "get_connection_status" {
        tool_result(status_result(arguments, "unavailable"))
    } else {
        tool_result(Err(DENIED))
    }
}

pub(super) fn lost_reply_result(name: &str) -> Value {
    if name == "get_connection_status" {
        return tool_result(Ok(json!({"status":"unavailable"})));
    }
    tool_result(Err(super::commands::missing_reply(name, true)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    #[test]
    fn common_stdio_clients_negotiate_a_supported_version() {
        for (requested, negotiated) in [
            ("2025-06-18", "2025-06-18"),
            (VERSION, VERSION),
            ("future", VERSION),
        ] {
            let mut bridge = Bridge::default();
            let request = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":requested,"clientInfo":{"name":"Independent Agent","version":"1"},"capabilities":{}}});
            let reply = bridge
                .handle(&serde_json::to_vec(&request).unwrap(), |_, _| None)
                .unwrap();
            assert_eq!(reply["result"]["protocolVersion"], negotiated);
        }
    }

    #[test]
    fn initialize_includes_the_app_icon_within_the_frame_limit() {
        for (fixed, headless) in [(false, false), (true, false), (false, true)] {
            let mut bridge = Bridge {
                fixed,
                headless: headless.then(|| headless::Session::new("test")),
                ..Bridge::default()
            };
            let request = json!({
                "jsonrpc": "2.0", "id": "\u{0001}".repeat(MAX_ID_BYTES), "method": "initialize",
                "params": {"protocolVersion": VERSION, "clientInfo": {"name": "fixture", "version": "1"}, "capabilities": {}}
            });
            let response = bridge
                .handle(&serde_json::to_vec(&request).unwrap(), |_, _| None)
                .unwrap();
            assert!(serde_json::to_vec(&response).unwrap().len() < MAX_BYTES);
            let icon = &response["result"]["serverInfo"]["icons"][0];
            assert_eq!(icon["mimeType"], "image/png");
            assert_eq!(icon["sizes"], json!(["64x64"]));
            let src = icon["src"]
                .as_str()
                .unwrap()
                .strip_prefix("data:image/png;base64,")
                .unwrap();
            let png = STANDARD.decode(src).unwrap();
            assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
            assert_eq!(&png[16..24], &[0, 0, 0, 64, 0, 0, 0, 64]);
            assert!(include_bytes!("../../icons/icon.icns")
                .windows(png.len())
                .any(|frame| frame == png));
        }
    }

    #[test]
    fn both_catalogs_expose_project_actions_but_only_headless_lists_projects() {
        for headless in [false, true] {
            let mut bridge = Bridge::default();
            if headless {
                bridge.headless = Some(headless::Session::new("test"));
            }
            let mut send =
                |message: Value| bridge.handle(&serde_json::to_vec(&message).unwrap(), |_, _| None);
            let init = send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":VERSION,"clientInfo":{"name":"fixture","version":"1"},"capabilities":{}}})).unwrap();
            assert_eq!(
                init["result"]["serverInfo"]["name"] == headless::NAME,
                headless
            );
            send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
            let mut entries = Vec::new();
            let mut params = json!({});
            loop {
                let page =
                    send(json!({"jsonrpc":"2.0","id":"\u{0001}".repeat(MAX_ID_BYTES),"method":"tools/list","params":params}))
                        .unwrap();
                assert!(page.to_string().len() + 1 <= MAX_BYTES);
                entries.extend_from_slice(page["result"]["tools"].as_array().unwrap());
                let Some(cursor) = page["result"]["nextCursor"].as_str() else {
                    break;
                };
                assert_eq!(cursor, format!("tools-{}", entries.len()));
                params = json!({"cursor":cursor});
            }
            assert_eq!(entries, if headless { headless::tools() } else { tools() });
            let icons = &init["result"]["serverInfo"]["icons"];
            assert!(icons.as_array().is_some_and(|list| !list.is_empty()));
            for tool in &entries {
                assert!(
                    tool.get("icons") == Some(icons),
                    "工具缺少应用图标：{}",
                    tool["name"]
                );
            }
            assert!(entries
                .iter()
                .any(|tool| tool["name"] == "request_project_action"));
            assert_eq!(
                entries.iter().any(|tool| tool["name"] == "list_projects"),
                headless
            );
            // 同名动作被识别，断开或未授权时仍不能执行。
            let project=send(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"request_project_action"}})).unwrap();
            assert_eq!(project["result"]["isError"], true);
            let rejected = if headless {
                "unknown_project_action"
            } else {
                "list_projects"
            };
            let result = send(
                json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":rejected}}),
            )
            .unwrap();
            assert_eq!(result["error"]["code"], -32602);
        }
    }
    #[test]
    fn malformed_tool_discovery_cursor_is_rejected_by_the_protocol() {
        let mut bridge = Bridge {
            ready: true,
            ..Bridge::default()
        };
        for params in [
            json!({"cursor":"junk"}),
            json!({"cursor":"tools-999999"}),
            json!({"cursor":2}),
        ] {
            let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":params});
            let result = bridge
                .handle(request.to_string().as_bytes(), |_, _| unreachable!())
                .unwrap();
            assert_eq!(result["error"]["code"], -32602);
        }
    }
    #[test]
    fn enlarged_tool_discovery_catalog_stays_in_order_and_within_wire_limit() {
        let catalog: Vec<_> = (0..100)
            .map(|i| json!({"name":format!("tool_{i}"),"description":"字".repeat(800)}))
            .collect();
        let mut names = Vec::new();
        let mut next = 0;
        let mut pages = 0;
        loop {
            let result = tools_page(&catalog, next).unwrap();
            let response = Bridge::completion(json!("\u{0001}".repeat(MAX_ID_BYTES)), result);
            assert!(response.to_string().len() < MAX_BYTES);
            names.extend(
                response["result"]["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|tool| tool["name"].clone()),
            );
            pages += 1;
            let Some(cursor) = response["result"]["nextCursor"].as_str() else {
                break;
            };
            next = cursor.strip_prefix("tools-").unwrap().parse().unwrap();
        }
        assert!(pages > 1);
        assert_eq!(
            names,
            catalog
                .iter()
                .map(|tool| tool["name"].clone())
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn disconnected_status_accepts_only_the_optional_wait_limit() {
        let mut bridge = Bridge {
            fixed: false,
            headless: None,
            host: Some("test".into()),
            ready: true,
        };
        for (args, valid) in [
            (json!({}), true),
            (json!({"waitMs":30_000}), true),
            (json!({"waitMs":30_001}), false),
            (json!({"waitMs":1.5}), false),
            (json!({"extra":true}), false),
        ] {
            let payload = json!({"id":1,"jsonrpc":"2.0","method":"tools/call","params":{"name":"get_connection_status","arguments":args}});
            let reply = bridge
                .handle(payload.to_string().as_bytes(), |_, _| None)
                .unwrap();
            if valid {
                assert_eq!(
                    reply["result"]["structuredContent"],
                    json!({"status":"unavailable"})
                );
            } else {
                assert_eq!(reply["result"], tool_result(Err(INVALID)));
            }
        }
    }

    #[test]
    fn lost_reply_semantics_follow_tool_side_effect_and_verification_role() {
        assert_eq!(
            lost_reply_result("get_connection_status")["structuredContent"]["status"],
            "unavailable"
        );
        for (name, expected) in [
            ("get_capabilities", "not_ready"),
            ("read_timeline", "not_ready"),
            ("get_operation", "not_ready"),
            ("verify_export", "operation_unconfirmed"),
            ("transcribe_media", "operation_unconfirmed"),
            ("request_apply_edits", "operation_unconfirmed"),
            ("request_export", "operation_unconfirmed"),
            ("cancel_job", "operation_unconfirmed"),
        ] {
            let payload = lost_reply_result(name);
            let error: Value =
                serde_json::from_str(payload["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(error["code"], expected, "{name}");
            assert_eq!(error["retryable"], false, "{name}");
        }
    }

    #[test]
    fn cancellation_notification_preserves_request_id_type_and_ignores_bad_shapes() {
        let mut bridge = Bridge {
            fixed: false,
            headless: None,
            host: Some("test".into()),
            ready: true,
        };
        let status = json!({
            "jsonrpc":"2.0",
            "id":8,
            "method":"tools/call",
            "params":{"name":"get_connection_status","arguments":{"waitMs":30000}}
        });
        assert!(matches!(
            bridge.prepare(status.to_string().as_bytes()),
            Action::Call { rpc_id, wait, .. } if rpc_id == json!(8) && wait == Duration::from_secs(30)
        ));
        let wrong_type = json!({
            "jsonrpc":"2.0",
            "method":"notifications/cancelled",
            "params":{"requestId":"8"}
        });
        let Action::Cancel { request_id } = bridge.prepare(wrong_type.to_string().as_bytes())
        else {
            panic!("valid cancellation notification was ignored");
        };
        assert_eq!(request_id, json!("8"));
        assert_ne!(request_id, json!(8));

        for params in [
            json!({}),
            json!({"requestId":8,"extra":true}),
            json!({"requestId":8,"reason":false}),
            json!({"requestId":8.5}),
        ] {
            let request = json!({
                "jsonrpc":"2.0",
                "method":"notifications/cancelled",
                "params":params
            });
            assert!(matches!(
                bridge.prepare(request.to_string().as_bytes()),
                Action::Response(None)
            ));
        }
    }

    #[test]
    fn oversized_reply_is_never_reported_as_success() {
        let mut bridge = Bridge::default();
        bridge.host = Some("test".into());
        bridge.ready = true;
        let payload = json!({"id":0,"jsonrpc":"2.0","method":"tools/call","params":{"name":"read_script","arguments":{}}});
        let result = bridge
            .handle(payload.to_string().as_bytes(), |_, _| {
                Some(tool_result(Ok(json!({"text":"a".repeat(MAX_BYTES)}))))
            })
            .unwrap();
        assert_eq!(result["result"]["isError"], true);
        assert!(result["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("result_too_large"));
    }

    #[test]
    fn handshake_and_permissions() {
        for fixed in [false, true] {
            let mut bridge = Bridge {
                fixed,
                ..Bridge::default()
            };
            let mut send =
                |request: Value| bridge.handle(&serde_json::to_vec(&request).unwrap(), |_, _| None);
            let list = json!({"jsonrpc":"2.0","id":0,"method":"tools/list"});
            assert!(send(list.clone()).unwrap()["error"].is_object());
            let init = send(json!({"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":VERSION,"clientInfo":{"name":"fixture","version":"1"},"capabilities":{}}})).unwrap();
            assert_eq!(init["result"]["protocolVersion"], VERSION);
            let mut guide = init["result"]["instructions"].as_str().unwrap();
            assert!(guide.contains("approved 后立即返回"));
            assert!(guide.contains("get_job"));
            for name in ["get_connection_status", "get_job"] {
                let catalog = tools();
                let tool = catalog.iter().find(|tool| tool["name"] == name).unwrap();
                let description = tool["description"].as_str().unwrap();
                assert!(description.contains("waitMs") && description.contains("get_job"));
            }
            assert!(guide.contains(if fixed {
                "自动接入当前已打开的剪辑工程"
            } else {
                "重新生成一次性配置"
            }));
            for step in [
                "get_connection_status",
                "waitMs",
                "awaiting_approval",
                "unavailable",
                "approved",
                "get_capabilities",
                "get_operation_receipt",
                "无需快照",
                "get_edit_context",
            ] {
                guide = guide
                    .split_once(step)
                    .unwrap_or_else(|| panic!("missing or misplaced step: {step}"))
                    .1;
            }
            assert!(send(json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
            let mut response = send(list.clone()).unwrap();
            let mut found = Vec::new();
            loop {
                found.extend(
                    response["result"]["tools"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .cloned(),
                );
                let Some(cursor) = response["result"]["nextCursor"].as_str() else {
                    break;
                };
                let mut next = list.clone();
                next["params"] = json!({"cursor":cursor});
                response = send(next).unwrap();
            }
            assert_eq!(found, tools());
            let call =
                |name| json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name}});
            assert_eq!(send(call("apply_pause")).unwrap()["error"]["code"], -32602);
            assert_eq!(
                send(call("get_edit_context")).unwrap()["result"]["isError"],
                true
            );
        }
    }
}
