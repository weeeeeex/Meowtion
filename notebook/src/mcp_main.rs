#![allow(dead_code)]
mod vault;
mod store;
mod search;
mod mcp_server;
mod open_target;
fn main(){
    let mut args=std::env::args().skip(1);let mut root=std::env::var_os("MEOWTION_VAULT").map(std::path::PathBuf::from);let mut read_only=false;
    while let Some(arg)=args.next(){match arg.as_str(){"--vault"=>root=args.next().map(Into::into),"--read-only"=>read_only=true,"--help"|"-h"=>{eprintln!("Meowtion MCP (stdio)\nUsage: meowtion-mcp --vault <notebook-folder> [--read-only]\nThe folder must already contain pages/. MEOWTION_VAULT may supply the path.");return},_=>{eprintln!("Unknown argument: {arg}");std::process::exit(2)}}}
    let Some(root)=root else{eprintln!("Pass --vault <notebook-folder> or set MEOWTION_VAULT.");std::process::exit(2)};
    if !root.is_absolute()||!root.join("pages").is_dir(){eprintln!("Choose an existing absolute Meowtion notebook folder containing pages/.");std::process::exit(2)}
    if let Err(error)=mcp_server::run(vault::Vault::new(root),read_only){eprintln!("{error}");std::process::exit(1)}
}
