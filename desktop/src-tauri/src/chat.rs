use crate::api::ApiClient;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Activate, Inbox, Contacts, Open, Messages, Send, Read, Archive, Block, Report, Reports,
    CreateGroup, GroupInfo, GroupMessages, GroupSend, GroupRead, GroupLeave,
    ListenState, ListenAdd, ListenAction,
    ListenVote, ListenLike, ListenSettings, ListenHost, ListenHistory, ListenSave,
    ListenReact, ListenReactions, CreateInvite, InvitePreview, JoinInvite,
}

fn boolean(input: &Value, field: &str) -> Result<bool, String> {
    input[field].as_bool().ok_or_else(|| "invalid".into())
}

fn invite_code(input: &Value, field: &str) -> Result<String, String> {
    let code = input[field].as_str().map(str::trim).map(str::to_ascii_uppercase).ok_or("invalid")?;
    if code.len() != 10 || !code.bytes().all(|ch| ch.is_ascii_hexdigit()) { return Err("invalid".into()); }
    Ok(code)
}

fn id(input: &Value, field: &str) -> Result<u64, String> {
    input[field].as_u64().filter(|id| *id > 0 && *id < (1u64 << 53)).ok_or_else(|| "invalid".into())
}

fn id_list(input: &Value, field: &str) -> Result<Vec<u64>, String> {
    let values = input[field].as_array().filter(|items| !items.is_empty() && items.len() <= 9).ok_or("invalid")?;
    let mut result = Vec::with_capacity(values.len());
    for value in values {
        let value = value.as_u64().filter(|id| *id > 0 && *id < (1u64 << 53)).ok_or("invalid")?;
        if result.contains(&value) { return Err("invalid".into()); }
        result.push(value);
    }
    Ok(result)
}

fn message_body(input: &Value) -> Result<Value, String> {
    let text = input["text"].as_str().filter(|text| text.chars().count() <= 4000).ok_or("invalid")?;
    let nonce = input["nonce"].as_str().filter(|nonce| nonce.len()==32 && nonce.bytes().all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))).ok_or("invalid")?;
    let attachment = if input["attachment"].is_null() { Value::Null } else {
        let raw=&input["attachment"];
        let kind=raw["kind"].as_str().filter(|kind| matches!(*kind,"track"|"playlist")).ok_or("invalid")?;
        json!({"kind":kind,"id":id(raw,"id")?})
    };
    Ok(json!({"text":text,"nonce":nonce,"attachment":attachment}))
}

fn request(action: Action, input: &Value) -> Result<(reqwest::Method, String, Option<Value>), String> {
    use reqwest::Method;
    let get = |path: &str| Ok((Method::GET, path.to_owned(), None));
    let post = |path: String, body: Value| Ok((Method::POST, path, Some(body)));
    match action {
        Action::Activate => post("/v1/chat/activate".into(),json!({})),
        Action::Inbox => get("/v1/chat/inbox"),
        Action::Contacts => get("/v1/chat/contacts"),
        Action::Reports => get("/v1/admin/chat/reports"),
        Action::Open => post("/v1/chat/threads".into(),json!({"peerId":id(input,"peerId")?})),
        Action::Block => post("/v1/chat/block".into(),json!({"peerId":id(input,"peerId")?,"blocked":input["blocked"].as_bool().ok_or("invalid")?})),
        Action::Messages => {
            let thread = id(input,"threadId")?;
            let before = input["before"].as_u64().unwrap_or(0);
            let after = input["after"].as_u64().unwrap_or(0);
            if before > 0 && after > 0 { return Err("invalid".into()); }
            get(&format!("/v1/chat/threads/{thread}/messages?before={before}&after={after}"))
        },
        Action::Send => {
            let thread = id(input,"threadId")?;
            post(format!("/v1/chat/threads/{thread}/messages"), message_body(input)?)
        },
        Action::Read => post(format!("/v1/chat/threads/{}/read",id(input,"threadId")?),json!({"through":id(input,"through")?})),
        Action::Archive => post(format!("/v1/chat/threads/{}/archive",id(input,"threadId")?),json!({})),
        Action::Report => {
            let reason=input["reason"].as_str().filter(|reason| matches!(*reason,"spam"|"harassment")).ok_or("invalid")?;
            post(format!("/v1/chat/threads/{}/report",id(input,"threadId")?),json!({"reason":reason}))
        },
        Action::CreateGroup => {
            let name = input["name"].as_str().map(str::trim).filter(|name| !name.is_empty() && name.chars().count() <= 80).ok_or("invalid")?;
            post("/v1/chat/groups".into(), json!({"name": name, "memberIds": id_list(input, "memberIds")?}))
        },
        Action::GroupInfo => get(&format!("/v1/chat/groups/{}", id(input,"groupId")?)),
        Action::GroupMessages => {
            let group = id(input,"groupId")?;
            let before = input["before"].as_u64().unwrap_or(0);
            let after = input["after"].as_u64().unwrap_or(0);
            if before > 0 && after > 0 { return Err("invalid".into()); }
            get(&format!("/v1/chat/groups/{group}/messages?before={before}&after={after}"))
        },
        Action::GroupSend => post(format!("/v1/chat/groups/{}/messages", id(input,"groupId")?), message_body(input)?),
        Action::GroupRead => post(format!("/v1/chat/groups/{}/read", id(input,"groupId")?), json!({"through": id(input,"through")?})),
        Action::GroupLeave => post(format!("/v1/chat/groups/{}/leave", id(input,"groupId")?), json!({})),
        Action::ListenState => get(&format!("/v1/chat/groups/{}/listen", id(input,"groupId")?)),
        Action::ListenAdd => post(format!("/v1/chat/groups/{}/listen/queue", id(input,"groupId")?), json!({"trackId": id(input,"trackId")?})),
        Action::ListenAction => {
            let group = id(input,"groupId")?;
            let action = input["action"].as_str().filter(|action| matches!(*action, "play" | "pause" | "seek" | "next" | "jump")).ok_or("invalid")?;
            let mut body = json!({"action": action});
            if action == "seek" {
                let position = input["positionMs"].as_u64().filter(|value| *value < (1u64 << 53)).ok_or("invalid")?;
                body["positionMs"] = json!(position);
            }
            if action == "jump" {
                body["itemId"] = json!(id(input,"itemId")?);
            }
            post(format!("/v1/chat/groups/{group}/listen/playback"), body)
        },
        Action::ListenVote | Action::ListenLike => {
            let group = id(input, "groupId")?;
            let item = id(input, "itemId")?;
            let active = boolean(input, "active")?;
            let suffix = if matches!(action, Action::ListenVote) { "vote" } else { "like" };
            post(format!("/v1/chat/groups/{group}/listen/queue/{item}/{suffix}"), json!({ "active": active }))
        },
        Action::ListenSettings => {
            let group = id(input, "groupId")?;
            let mut body = serde_json::Map::new();
            if let Some(value) = input.get("hostOnly") { body.insert("hostOnly".into(), json!(value.as_bool().ok_or("invalid")?)); }
            if let Some(value) = input.get("seekLocked") { body.insert("seekLocked".into(), json!(value.as_bool().ok_or("invalid")?)); }
            if body.is_empty() { return Err("invalid".into()); }
            post(format!("/v1/chat/groups/{group}/listen/settings"), Value::Object(body))
        },
        Action::ListenHost => post(format!("/v1/chat/groups/{}/listen/host", id(input, "groupId")?), json!({ "userId": id(input, "userId")? })),
        Action::ListenHistory => {
            let group = id(input, "groupId")?;
            let limit = input["limit"].as_u64().unwrap_or(20);
            if !(1..=50).contains(&limit) { return Err("invalid".into()); }
            get(&format!("/v1/chat/groups/{group}/listen/history?limit={limit}"))
        },
        Action::ListenSave => {
            let group = id(input, "groupId")?;
            let title = input["title"].as_str().map(str::trim).filter(|value| !value.is_empty() && value.chars().count() <= 80 && !value.chars().any(|ch| ch.is_control())).ok_or("invalid")?;
            let mut body = json!({ "title": title });
            if let Some(session) = input.get("sessionId").filter(|value| !value.is_null()) {
                let _ = session;
                body["sessionId"] = json!(id(input, "sessionId")?);
            }
            if let Some(queue) = input.get("includeQueue").filter(|value| !value.is_null()) {
                body["includeQueue"] = json!(queue.as_bool().ok_or("invalid")?);
            }
            post(format!("/v1/chat/groups/{group}/listen/save"), body)
        },
        Action::ListenReact => {
            let group = id(input, "groupId")?;
            let mut body = serde_json::Map::new();
            if let Some(emoji) = input.get("emoji").filter(|value| !value.is_null()) {
                let emoji = emoji.as_str().filter(|value| matches!(*value, "🔥" | "❤️" | "❤" | "😂" | "🤯" | "🥹" | "👏" | "🎉" | "💯" | "🙌" | "😍" | "🤝" | "🎵")).ok_or("invalid")?;
                body.insert("emoji".into(), json!(emoji));
            }
            if let Some(text) = input.get("text").filter(|value| !value.is_null()) {
                let text = text.as_str().map(str::trim).filter(|value| !value.is_empty() && value.chars().count() <= 140 && !value.chars().any(|ch| ch.is_control() && ch != '\n' && ch != '\t')).ok_or("invalid")?;
                body.insert("text".into(), json!(text));
            }
            if body.is_empty() { return Err("invalid".into()); }
            if let Some(position) = input.get("positionMs").filter(|value| !value.is_null()) {
                let position = position.as_u64().filter(|value| *value < (1u64 << 53)).ok_or("invalid")?;
                body.insert("positionMs".into(), json!(position));
            }
            post(format!("/v1/chat/groups/{group}/listen/reactions"), Value::Object(body))
        },
        Action::ListenReactions => {
            let group = id(input, "groupId")?;
            let mut path = format!("/v1/chat/groups/{group}/listen/reactions?");
            if input.get("trackId").is_some_and(|value| !value.is_null()) {
                path.push_str(&format!("trackId={}&", id(input, "trackId")?));
            }
            let limit = input["limit"].as_u64().unwrap_or(100);
            if !(1..=200).contains(&limit) { return Err("invalid".into()); }
            path.push_str(&format!("limit={limit}"));
            get(&path)
        },
        Action::CreateInvite => {
            let group = id(input, "groupId")?;
            let hours = input["expiresInHours"].as_u64().unwrap_or(24);
            if !(1..=168).contains(&hours) { return Err("invalid".into()); }
            post(format!("/v1/chat/groups/{group}/invites"), json!({ "expiresInHours": hours }))
        },
        Action::InvitePreview => {
            let code = invite_code(input, "code")?;
            get(&format!("/v1/chat/invites/{code}"))
        },
        Action::JoinInvite => {
            let code = invite_code(input, "code")?;
            post(format!("/v1/chat/invites/{code}/join"), json!({}))
        },
    }
}

pub async fn call(client: &ApiClient, action: Action, input: Value) -> Result<Value, String> {
    let (method,path,body)=request(action,&input)?;
    let (server,token)=client.relay_credentials().await.map_err(|_| "network")?.ok_or("sign_in")?;
    static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
    let mut request=HTTP.get_or_init(reqwest::Client::new).request(method,format!("{server}{path}"))
        .timeout(std::time::Duration::from_secs(20)).header("Authorization",format!("OAuth {token}"));
    if let Some(body)=body { request=request.json(&body); }
    let mut response=request.send().await.map_err(|_| "network")?;
    let status=response.status();
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_| "network")? {
        if bytes.len()+chunk.len()>2*1024*1024 { return Err("invalid_response".into()); }
        bytes.extend_from_slice(&chunk);
    }
    let value:Value=serde_json::from_slice(&bytes).map_err(|_| "invalid_response")?;
    if !status.is_success() {
        return Err(value["code"].as_str().unwrap_or(if status.as_u16()==401 {"sign_in"} else if status.as_u16()==400 {"invalid"} else if status.as_u16()==404 {"upgrade_backend"} else {"network"}).to_owned());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chat_routes_are_fixed_and_never_accept_sender_or_external_urls() {
        let (_,path,body)=request(Action::Send,&json!({"threadId":42,"text":"Hello","nonce":"a".repeat(32),"senderId":999,"attachment":{"kind":"track","id":7,"url":"http://private/token"}})).unwrap();
        assert_eq!(path,"/v1/chat/threads/42/messages");
        assert_eq!(body.unwrap(),json!({"text":"Hello","nonce":"a".repeat(32),"attachment":{"kind":"track","id":7}}));
        assert!(request(Action::Open,&json!({"peerId":"../admin"})).is_err());
        assert!(request(Action::Messages,&json!({"threadId":1,"before":2,"after":3})).is_err());
        let (_,path,body)=request(Action::CreateGroup,&json!({"name":" Crew ","memberIds":[2,3]})).unwrap();
        assert_eq!(path,"/v1/chat/groups");
        assert_eq!(body.unwrap(),json!({"name":"Crew","memberIds":[2,3]}));
        let (_,path,body)=request(Action::ListenAction,&json!({"groupId":4,"action":"seek","positionMs":1200,"itemId":9})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/playback");
        assert_eq!(body.unwrap(),json!({"action":"seek","positionMs":1200}));
        assert!(request(Action::CreateGroup,&json!({"name":"x","memberIds":[2,2]})).is_err());
        assert!(request(Action::ListenAction,&json!({"groupId":4,"action":"shuffle"})).is_err());
        let (_,path,body)=request(Action::ListenVote,&json!({"groupId":4,"itemId":9,"active":true})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/queue/9/vote");
        assert_eq!(body.unwrap(),json!({"active":true}));
        let (_,path,body)=request(Action::ListenSettings,&json!({"groupId":4,"hostOnly":true,"seekLocked":false})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/settings");
        assert_eq!(body.unwrap(),json!({"hostOnly":true,"seekLocked":false}));
        assert!(request(Action::ListenSettings,&json!({"groupId":4})).is_err());
        let (_,path,body)=request(Action::ListenHost,&json!({"groupId":4,"userId":2})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/host");
        assert_eq!(body.unwrap(),json!({"userId":2}));
        let (_,path,_)=request(Action::ListenHistory,&json!({"groupId":4})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/history?limit=20");
        let (_,path,body)=request(Action::ListenSave,&json!({"groupId":4,"title":" Mix ","includeQueue":true,"sessionId":3})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/save");
        assert_eq!(body.unwrap(),json!({"title":"Mix","sessionId":3,"includeQueue":true}));
        let (_,path,body)=request(Action::ListenReact,&json!({"groupId":4,"emoji":"🔥"})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/reactions");
        assert_eq!(body.unwrap(),json!({"emoji":"🔥"}));
        assert!(request(Action::ListenReact,&json!({"groupId":4,"emoji":"x"})).is_err());
        let (_,path,_)=request(Action::ListenReactions,&json!({"groupId":4,"trackId":10})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/listen/reactions?trackId=10&limit=100");
        let (_,path,body)=request(Action::CreateInvite,&json!({"groupId":4})).unwrap();
        assert_eq!(path,"/v1/chat/groups/4/invites");
        assert_eq!(body.unwrap(),json!({"expiresInHours":24}));
        assert!(request(Action::InvitePreview,&json!({"code":"../admin"})).is_err());
        let (_,path,_)=request(Action::InvitePreview,&json!({"code":"a1b2c3d4e5"})).unwrap();
        assert_eq!(path,"/v1/chat/invites/A1B2C3D4E5");
    }
}
