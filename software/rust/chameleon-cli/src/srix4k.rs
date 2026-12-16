//! CLI support for the legacy ST SRIX4K ISO14443-B/SR tag.

use crate::ui;
use chameleon_client::{Client, HfReader, HfTag, Result};
use clap::Subcommand;
use std::{
    io::Write,
    path::PathBuf,
    sync::{Arc, atomic::AtomicBool},
};

const SRIX4K_PRODUCT_CODE: u8 = 0x03;
const SRIX4K_BLOCKS: u8 = 128;
const SRIX4K_BLOCK_BYTES: usize = 4;

#[derive(Subcommand)]
pub enum Command {
    /// Identify the physical SRIX4K chip and memory geometry.
    Info,
    /// Print the verified eight-byte UID.
    Uid,
    /// Read one four-byte block.
    Read {
        /// Block address from 0 to 127.
        #[arg(long, value_parser = clap::value_parser!(u16).range(0..=127))]
        block: u16,
    },
    /// Read all 128 blocks and export the UID plus memory.
    Dump {
        /// Destination binary file. Existing files are never overwritten.
        #[arg(long)]
        output: PathBuf,
    },
    /// Write one four-byte block and verify it by rereading.
    Write {
        /// Block address from 0 to 127.
        #[arg(long, value_parser = clap::value_parser!(u16).range(0..=127))]
        block: u16,
        /// New value as exactly eight hexadecimal digits.
        #[arg(long)]
        value: String,
    },
}

fn srix4k(reader: &mut HfReader<'_>) -> Result<HfTag> {
    let tag = reader.st25tb()?;
    match &tag {
        HfTag::St25tb {
            uid: [0xd0, 0x02, SRIX4K_PRODUCT_CODE, ..],
            blocks: SRIX4K_BLOCKS,
            ..
        } => Ok(tag),
        HfTag::St25tb {
            uid,
            blocks,
            chip_id,
        } => Err(format!(
            "Presented tag is {}, not SRIX4K (UID {}, Chip ID {:02X}, blocks {})",
            tag.name(),
            ui::uid_text(uid),
            chip_id,
            blocks
        )
        .into()),
        _ => Err("Presented tag is not an ISO14443-B/ST25TB/SR tag".into()),
    }
}

pub fn run(command: Command, port: Option<&str>, cancelled: Arc<AtomicBool>) -> Result<()> {
    let mut client = Client::connect(port, cancelled)?;
    let mut reader = HfReader::begin(&mut client)?;
    let tag = srix4k(&mut reader)?;

    match command {
        Command::Info => {
            reader.finish()?;
            println!("SRIX4K READER");
            println!("Protocol: ISO14443-B / ST25TB-SR");
            println!("UID: {}", ui::uid_text(tag.uid()));
            println!("Identification: SRIX4K");
            println!(
                "Chip ID: {:02X}",
                match &tag {
                    HfTag::St25tb { chip_id, .. } => *chip_id,
                    _ => unreachable!(),
                }
            );
            println!("Status: DETECTED");
            println!("Memory: 128 x 4 bytes");
        }
        Command::Uid => {
            reader.finish()?;
            println!("SRIX4K READER");
            println!("UID: {}", ui::uid_text(tag.uid()));
            println!("Identification: SRIX4K");
            println!("Status: DETECTED");
        }
        Command::Read { block } => {
            let bytes = reader.read(&tag, block)?;
            reader.finish()?;
            let hex = bytes
                .iter()
                .map(|byte| format!("{byte:02X}"))
                .collect::<Vec<_>>()
                .join(" ");
            println!("SRIX4K READER");
            println!("UID: {}", ui::uid_text(tag.uid()));
            println!("Block {block:03}: {hex}");
            println!("READ STATUS: COMPLETED");
        }
        Command::Dump { output } => {
            if matches!(
                output.extension().and_then(|value| value.to_str()),
                Some("bin" | "BIN")
            ) {
                // Continue.
            } else {
                return Err("SRIX4K dump output must use the .bin extension".into());
            }
            if output.exists() {
                return Err("Dump output already exists".into());
            }

            let snapshot = reader.dump(&tag)?;
            reader.finish()?;
            if !snapshot.complete || snapshot.memory.len() != SRIX4K_BLOCKS as usize {
                return Err("SRIX4K dump incomplete".into());
            }

            let mut data = Vec::with_capacity(8 + SRIX4K_BLOCKS as usize * SRIX4K_BLOCK_BYTES);
            data.extend_from_slice(&snapshot.uid);
            for block in &snapshot.memory {
                data.extend_from_slice(block.ok_or("SRIX4K dump contains unread blocks")?.as_ref());
            }

            let mut file = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&output)?;
            file.write_all(&data)?;

            println!("SRIX4K MEMORY DUMP");
            println!("UID: {}", ui::uid_text(&snapshot.uid));
            println!("READ STATUS: COMPLETED");
            println!("READ BLOCKS: {}", snapshot.memory.len());
            println!(
                "FAILED BLOCKS: {}",
                snapshot
                    .memory
                    .iter()
                    .filter(|block| block.is_none())
                    .count()
            );
            println!("Saved: {}", output.display());
        }
        Command::Write { block, value } => {
            if block > 127 {
                return Err("SRIX4K block address must be 0 to 127".into());
            }
            let text = value.trim().trim_start_matches("0x").trim_start_matches("0X");
            if text.len() != 8 || !text.chars().all(|character| character.is_ascii_hexdigit()) {
                return Err("SRIX4K value must contain exactly eight hexadecimal digits".into());
            }
            let bytes = (0..8).step_by(2).map(|offset| {
                u8::from_str_radix(&text[offset..offset + 2], 16)
            }).collect::<std::result::Result<Vec<_>, _>>()?;
            let mut after = [0u8; 4];
            after.copy_from_slice(&bytes);

            let written = reader.write_st25tb(&tag, block as u8, after)?;
            let reread = reader.read(&tag, block)?;
            reader.finish()?;
            if written != after || reread != after {
                return Err("SRIX4K write verification failed; reread the tag before retrying".into());
            }
            println!("SRIX4K BLOCK WRITE");
            println!("UID: {}", ui::uid_text(tag.uid()));
            println!("Block {block:03}: {:02X} {:02X} {:02X} {:02X}",
                after[0], after[1], after[2], after[3]);
            println!("WRITE STATUS: VERIFIED");
        }
    }
    Ok(())
}
