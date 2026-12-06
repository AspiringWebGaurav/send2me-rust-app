use crate::database::DriveDb;
use crate::protocol::{DriveEvent, DriveFileMeta, DriveMessage};
use crate::state::{DriveCommand, DriveState, SharedDriveState, VirtualFile};
use anyhow::{anyhow, Result};
use iroh::net::endpoint::Connection;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{mpsc, RwLock};

const MAX_CONTROL_FRAME_BYTES: usize = 1024 * 1024;

async fn write_control_message(
    send: &mut iroh::net::endpoint::SendStream,
    msg: &DriveMessage,
) -> Result<()> {
    let bytes = serde_json::to_vec(msg)?;
    if bytes.len() > MAX_CONTROL_FRAME_BYTES {
        return Err(anyhow!("Control message exceeds max frame size"));
    }
    send.write_all(&(bytes.len() as u32).to_be_bytes()).await?;
    send.write_all(&bytes).await?;
    Ok(())
}

async fn read_control_message(
    recv: &mut iroh::net::endpoint::RecvStream,
) -> Result<DriveMessage> {
    let mut len_buf = [0u8; 4];
    recv.read_exact(&mut len_buf).await?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > MAX_CONTROL_FRAME_BYTES {
        return Err(anyhow!("Invalid control frame size: {}", len));
    }
    let mut payload = vec![0u8; len];
    recv.read_exact(&mut payload).await?;
    let msg = serde_json::from_slice::<DriveMessage>(&payload)?;
    Ok(msg)
}

fn default_drive_download_dir() -> PathBuf {
    if let Some(dl) = dirs::download_dir() {
        let dir = dl.join("Send2Me");
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    PathBuf::from(".")
}

pub struct DriveManager {
    pub state: SharedDriveState,
    pub db: Arc<DriveDb>,
    pub tx: mpsc::UnboundedSender<DriveEvent>,
}

impl DriveManager {
    pub fn new(db_path: PathBuf, tx: mpsc::UnboundedSender<DriveEvent>) -> Result<Self> {
        let db = DriveDb::new(db_path)?;
        let state = Arc::new(RwLock::new(DriveState::new()));

        Ok(Self {
            state,
            db: Arc::new(db),
            tx,
        })
    }

    pub async fn set_download_dir(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        let mut state = self.state.write().await;
        state.download_dir = Some(dir);
    }

    pub async fn get_download_dir(&self) -> PathBuf {
        let state = self.state.read().await;
        state
            .download_dir
            .clone()
            .unwrap_or_else(default_drive_download_dir)
    }

    pub async fn start_room(&self) {
        let mut state = self.state.write().await;
        state.is_online = true;
    }

    pub async fn close_room(&self) {
        let mut state = self.state.write().await;
        state.is_online = false;

        for (_, sender) in state.active_guests.values() {
            let _ = sender.send(DriveCommand::Kick);
        }

        state.active_guests.clear();
        state.pending_requests.clear();
    }

    pub async fn leave_room(&self) {
        let tx = {
            let mut state = self.state.write().await;
            state.guest_connected = false;
            state.remote_files.clear();
            state.host_cmd_tx.take()
        };
        if let Some(sender) = tx {
            let _ = sender.send(DriveCommand::Leave);
        }
    }

    pub async fn add_virtual_file(&self, absolute_path: PathBuf) -> Result<DriveFileMeta> {
        let metadata = tokio::fs::metadata(&absolute_path).await?;
        if !metadata.is_file() {
            return Err(anyhow!("Only regular files can be shared in Drive"));
        }

        let file_name = absolute_path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        let size = metadata.len();
        let file_id = uuid::Uuid::new_v4().to_string();

        let meta = DriveFileMeta {
            id: file_id.clone(),
            name: file_name,
            size,
            is_folder: false,
            added_at: chrono::Utc::now().timestamp(),
        };

        let mut state = self.state.write().await;
        if let Some(existing) = state
            .files
            .values()
            .find(|v| v.absolute_path == absolute_path)
            .map(|v| v.meta.clone())
        {
            return Ok(existing);
        }

        state.files.insert(
            file_id,
            VirtualFile {
                meta: meta.clone(),
                absolute_path,
            },
        );

        for (_, sender) in state.active_guests.values() {
            let _ = sender.send(DriveCommand::RefreshFiles);
        }

        Ok(meta)
    }

    pub async fn remove_virtual_file(&self, file_id: &str) -> Result<()> {
        let mut state = self.state.write().await;
        state.files.remove(file_id);

        for (_, sender) in state.active_guests.values() {
            let _ = sender.send(DriveCommand::RefreshFiles);
        }

        Ok(())
    }

    pub async fn handle_connection(&self, connection: Connection) {
        tracing::info!(
            "P2P Drive received a connection from {:?}",
            connection.remote_address()
        );

        let is_online = self.state.read().await.is_online;
        if !is_online {
            tracing::warn!("Rejecting P2P Drive connection: Room is offline");
            connection.close(0u32.into(), b"room_offline");
            return;
        }

        let state_clone = self.state.clone();
        let tx = self.tx.clone();
        let dl_dir = self.get_download_dir().await;
        tokio::spawn(async move {
            if let Err(e) = Self::session_loop(connection, state_clone, tx, dl_dir).await {
                tracing::error!("P2P Drive session error: {}", e);
            }
        });
    }

    async fn session_loop(
        connection: Connection,
        state: SharedDriveState,
        tx: mpsc::UnboundedSender<DriveEvent>,
        dl_dir: PathBuf,
    ) -> Result<()> {
        let (mut send, mut recv) = connection.accept_bi().await?;

        let remote_addr = connection.remote_address().to_string();
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();

        {
            let mut st = state.write().await;
            st.active_guests
                .insert(remote_addr.clone(), ("Guest Device".to_string(), cmd_tx));
        }

        tx.send(DriveEvent::GuestConnected {
            node_id: remote_addr.clone(),
            name: "Guest Device".to_string(),
        })
        .ok();

        let conn_clone = connection.clone();
        let tx_clone_for_engine = tx.clone();
        tokio::spawn(async move {
            let _ = crate::engine::DriveEngine::accept_incoming_files(
                conn_clone,
                dl_dir,
                tx_clone_for_engine,
            )
            .await;
        });

        loop {
            tokio::select! {
                cmd = cmd_rx.recv() => {
                    let Some(c) = cmd else {
                        break;
                    };
                    match c {
                        DriveCommand::ApproveRequest(req_id) => {
                            let (req_opt, vfile_opt) = {
                                let mut st = state.write().await;
                                let req = st.pending_requests.remove(&req_id);
                                let vfile = req
                                    .as_ref()
                                    .and_then(|r| r.target_file_id.as_ref())
                                    .and_then(|fid| st.files.get(fid))
                                    .cloned();
                                (req, vfile)
                            };

                            if let Some(req) = req_opt {
                                let mut approved = true;
                                if req.request_type == "Download" {
                                    if let Some(vfile) = vfile_opt {
                                        let abs_path = vfile.absolute_path.clone();
                                        let file_name = vfile.meta.name.clone();
                                        let file_size = vfile.meta.size;
                                        let conn = connection.clone();
                                        let r_id = req_id.clone();
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            match crate::engine::DriveEngine::send_file_to_guest(&conn, r_id, abs_path).await {
                                                Ok(()) => {
                                                    let _ = tx_clone.send(DriveEvent::TransferCompleted {
                                                        file_name,
                                                        file_size,
                                                        is_upload: true,
                                                    });
                                                }
                                                Err(e) => {
                                                    let _ = tx_clone.send(DriveEvent::TransferFailed {
                                                        file_name,
                                                        error: e.to_string(),
                                                    });
                                                }
                                            }
                                        });
                                    } else {
                                        approved = false;
                                        let _ = tx.send(DriveEvent::TransferFailed {
                                            file_name: req.file_name,
                                            error: "Shared file is no longer available".to_string(),
                                        });
                                    }
                                }
                                let msg = DriveMessage::RequestDecision {
                                    request_id: req_id,
                                    approved,
                                };
                                if write_control_message(&mut send, &msg).await.is_err() {
                                    break;
                                }
                            }
                        }
                        DriveCommand::DenyRequest(req_id) => {
                            {
                                let mut st = state.write().await;
                                st.pending_requests.remove(&req_id);
                            }
                            let msg = DriveMessage::RequestDecision {
                                request_id: req_id,
                                approved: false,
                            };
                            if write_control_message(&mut send, &msg).await.is_err() {
                                break;
                            }
                        }
                        DriveCommand::Kick | DriveCommand::Leave => {
                            break;
                        }
                        DriveCommand::RefreshFiles => {
                            let files: Vec<_> = {
                                let st = state.read().await;
                                st.files.values().map(|v| v.meta.clone()).collect()
                            };
                            let resp = DriveMessage::ListResponse { files };
                            if write_control_message(&mut send, &resp).await.is_err() {
                                break;
                            }
                        }
                        DriveCommand::RequestDownload(_) | DriveCommand::RequestUpload(_) => {}
                    }
                }

                result = read_control_message(&mut recv) => {
                    match result {
                        Ok(msg) => match msg {
                            DriveMessage::ListRequest => {
                                let files: Vec<_> = {
                                    let st = state.read().await;
                                    st.files.values().map(|v| v.meta.clone()).collect()
                                };
                                let resp = DriveMessage::ListResponse { files };
                                if write_control_message(&mut send, &resp).await.is_err() {
                                    break;
                                }
                            }
                            DriveMessage::DownloadRequest { request_id, file_id } => {
                                let mut st = state.write().await;
                                let Some(vfile) = st.files.get(&file_id).cloned() else {
                                    tracing::warn!("Host received DownloadRequest for unknown file_id: {}", file_id);
                                    let deny = DriveMessage::RequestDecision {
                                        request_id,
                                        approved: false,
                                    };
                                    drop(st);
                                    let _ = write_control_message(&mut send, &deny).await;
                                    continue;
                                };

                                let req = crate::state::DriveRequest {
                                    id: request_id.clone(),
                                    request_type: "Download".to_string(),
                                    guest_node_id: remote_addr.clone(),
                                    file_name: vfile.meta.name.clone(),
                                    file_size: vfile.meta.size,
                                    target_file_id: Some(file_id.clone()),
                                    timestamp: chrono::Utc::now().timestamp(),
                                };
                                st.pending_requests.insert(request_id.clone(), req);

                                tx.send(DriveEvent::RequestReceived {
                                    request_id,
                                    request_type: "Download".to_string(),
                                    guest_node_id: remote_addr.clone(),
                                    file_name: vfile.meta.name,
                                    file_size: vfile.meta.size,
                                    target_file_id: Some(file_id),
                                })
                                .ok();
                            }
                            DriveMessage::UploadRequest {
                                request_id,
                                file_name,
                                file_size,
                            } => {
                                let mut st = state.write().await;
                                let req = crate::state::DriveRequest {
                                    id: request_id.clone(),
                                    request_type: "Upload".to_string(),
                                    guest_node_id: remote_addr.clone(),
                                    file_name: file_name.clone(),
                                    file_size,
                                    target_file_id: None,
                                    timestamp: chrono::Utc::now().timestamp(),
                                };
                                st.pending_requests.insert(request_id.clone(), req);

                                tx.send(DriveEvent::RequestReceived {
                                    request_id,
                                    request_type: "Upload".to_string(),
                                    guest_node_id: remote_addr.clone(),
                                    file_name,
                                    file_size,
                                    target_file_id: None,
                                })
                                .ok();
                            }
                            DriveMessage::ChatMessage {
                                sender_name,
                                content,
                                ..
                            } => {
                                tx.send(DriveEvent::ChatMessageReceived {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    sender_name,
                                    content,
                                    is_host: false,
                                })
                                .ok();
                            }
                            _ => {}
                        },
                        Err(_) => break,
                    }
                }
            }
        }

        {
            let mut st = state.write().await;
            st.active_guests.remove(&remote_addr);
            st.pending_requests
                .retain(|_, req| req.guest_node_id != remote_addr);
        }
        connection.close(0u32.into(), b"session_ended");
        tx.send(DriveEvent::GuestDisconnected {
            node_id: remote_addr,
        })
        .ok();
        Ok(())
    }

    pub async fn join_room(&self, connection: Connection) {
        tracing::info!("P2P Drive Guest connected to Host");

        // Close any stale prior guest session before starting a new one.
        self.leave_room().await;

        let state_clone = self.state.clone();
        let tx = self.tx.clone();
        let dl_dir = self.get_download_dir().await;
        tokio::spawn(async move {
            if let Err(e) = Self::guest_session_loop(connection, state_clone, tx, dl_dir).await {
                tracing::error!("P2P Drive guest session error: {}", e);
            }
        });
    }

    async fn guest_session_loop(
        connection: Connection,
        state: SharedDriveState,
        tx: mpsc::UnboundedSender<DriveEvent>,
        dl_dir: PathBuf,
    ) -> Result<()> {
        let (mut send, mut recv) = connection.open_bi().await?;

        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel();

        {
            let mut st = state.write().await;
            st.host_cmd_tx = Some(cmd_tx);
            st.guest_connected = true;
            st.remote_files.clear();
        }

        write_control_message(&mut send, &DriveMessage::ListRequest).await?;

        let conn_clone = connection.clone();
        let tx_clone_for_engine = tx.clone();
        tokio::spawn(async move {
            let _ = crate::engine::DriveEngine::accept_incoming_files(
                conn_clone,
                dl_dir,
                tx_clone_for_engine,
            )
            .await;
        });

        let mut pending_uploads: std::collections::HashMap<String, PathBuf> =
            std::collections::HashMap::new();

        loop {
            tokio::select! {
                cmd = cmd_rx.recv() => {
                    let Some(c) = cmd else {
                        break;
                    };
                    match c {
                        DriveCommand::RequestDownload(file_id) => {
                            let req_id = uuid::Uuid::new_v4().to_string();
                            let msg = DriveMessage::DownloadRequest {
                                request_id: req_id,
                                file_id,
                            };
                            if write_control_message(&mut send, &msg).await.is_err() {
                                break;
                            }
                        }
                        DriveCommand::RequestUpload(path) => {
                            let req_id = uuid::Uuid::new_v4().to_string();
                            if let Ok(meta) = tokio::fs::metadata(&path).await {
                                if !meta.is_file() {
                                    let _ = tx.send(DriveEvent::TransferFailed {
                                        file_name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                                        error: "Only regular files can be uploaded".to_string(),
                                    });
                                    continue;
                                }
                                let file_name = path
                                    .file_name()
                                    .unwrap_or_default()
                                    .to_string_lossy()
                                    .to_string();
                                let msg = DriveMessage::UploadRequest {
                                    request_id: req_id.clone(),
                                    file_name,
                                    file_size: meta.len(),
                                };
                                pending_uploads.insert(req_id, path);
                                if write_control_message(&mut send, &msg).await.is_err() {
                                    break;
                                }
                            }
                        }
                        DriveCommand::Leave | DriveCommand::Kick => {
                            break;
                        }
                        _ => {}
                    }
                }

                result = read_control_message(&mut recv) => {
                    match result {
                        Ok(msg) => match msg {
                            DriveMessage::ListResponse { files } => {
                                {
                                    let mut st = state.write().await;
                                    st.remote_files = files.clone();
                                }
                                tx.send(DriveEvent::GuestFilesUpdated { files }).ok();
                            }
                            DriveMessage::RequestDecision {
                                request_id,
                                approved,
                            } => {
                                tx.send(DriveEvent::GuestDownloadDecision {
                                    request_id: request_id.clone(),
                                    approved,
                                })
                                .ok();
                                if approved {
                                    if let Some(path) = pending_uploads.remove(&request_id) {
                                        let file_name = path
                                            .file_name()
                                            .unwrap_or_default()
                                            .to_string_lossy()
                                            .to_string();
                                        let file_size = tokio::fs::metadata(&path).await.map(|m| m.len()).unwrap_or(0);
                                        let conn = connection.clone();
                                        let r_id = request_id.clone();
                                        let tx_clone = tx.clone();
                                        tokio::spawn(async move {
                                            match crate::engine::DriveEngine::send_file_to_guest(&conn, r_id, path).await {
                                                Ok(()) => {
                                                    let _ = tx_clone.send(DriveEvent::TransferCompleted {
                                                        file_name,
                                                        file_size,
                                                        is_upload: true,
                                                    });
                                                }
                                                Err(e) => {
                                                    let _ = tx_clone.send(DriveEvent::TransferFailed {
                                                        file_name,
                                                        error: e.to_string(),
                                                    });
                                                }
                                            }
                                        });
                                    }
                                } else {
                                    pending_uploads.remove(&request_id);
                                }
                            }
                            _ => {}
                        },
                        Err(_) => break,
                    }
                }
            }
        }

        {
            let mut st = state.write().await;
            st.guest_connected = false;
            st.host_cmd_tx = None;
            st.remote_files.clear();
        }
        connection.close(0u32.into(), b"guest_disconnected");
        tx.send(DriveEvent::HostDisconnected).ok();
        Ok(())
    }
}
