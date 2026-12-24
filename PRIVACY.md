# Privacy

SidePiper's author receives nothing. It has no telemetry, no statistics, no account and no central server.

## Where your data goes

- **From VS Code to your own server.** The extension connects to the address you entered and to nothing else on the internet. It can also ask an app that it started on your own computer whether it answers.
- **From your server to Anthropic.** Claude Code runs on your server and sends Anthropic what you write, the pictures and files you attach, and everything Claude reads or gets back while it works on your project, such as parts of files and the output of commands. Anthropic's [privacy policy](https://www.anthropic.com/legal/privacy) and the settings of your Claude account apply to that.
- **Web searches.** Claude can search the web, through Claude Code on your server.

## What is kept

| Where | What | How to delete it |
|---|---|---|
| Your server, `~/.sidepiper` | The access key, the conversations, the pictures you sent and a link to the folder with your own skills | Delete a conversation in SidePiper, or delete the folder |
| Your server, `~/.claude` | Claude Code's own copy of each conversation, with attached text, pictures and the parts of files that Claude read | It stays when you delete a conversation in SidePiper. The [guide](apps/server/install/GUIDE.md#conversations-and-disk-space) has the command |
| Your computer, VS Code's storage for the folder | Text you haven't sent yet, the originals of files that Claude changed (for Undo), and a record of the latest changes and commands with their results. **Not encrypted** | The originals go with Keep or Undo, or when you delete the conversation. The rest is in VS Code's `workspaceStorage` folder |
| Your computer, VS Code's protected storage | The access key, only if your server runs on the same computer. With SSH it is never saved there | Disconnect removes it |
| Your computer, VS Code's storage for SidePiper | The server's address, a random ID for the computer, and your last choice of model | Uninstalling an extension can leave its storage behind. It is in VS Code's `globalStorage` folder |

SidePiper never reads, copies or sends your Claude sign-in. The access key and what was said never go into a log. **Copy details for support** copies a short report for you to paste where you like, without your key, address, folder or conversations. SidePiper itself sends it nowhere.

Files that usually hold passwords or keys are never read for Claude. A password inside an ordinary file can be read, and so can everything that a command you allow prints.
