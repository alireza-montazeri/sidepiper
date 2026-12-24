# Security

## Report a problem

Please don't describe a security problem in a public issue.

On GitHub, open the **Security** tab of this repository and press [Report a vulnerability](https://github.com/alireza-montazeri/sidepiper/security/advisories/new). Only you and the maintainer can read it. If GitHub doesn't offer that, open an issue that only says you found something, without any details, and you will be asked how to send them.

Say which version you use, what an attacker needs to have already, and how to see the problem. Never include an access key or anything of a Claude sign-in.

One person maintains SidePiper in spare time, so an answer can take a few days.

## Which versions get fixes

Only the latest [release](https://github.com/alireza-montazeri/sidepiper/releases/latest).

## What to expect from it

- Whoever can sign in to your server's account, or has its access key, can use Claude there. Use a server that holds nothing else that matters.
- A command that you allow can do everything that you can do on your computer. So can Claude in Auto mode, except for what Claude Code's own check stops.
- Claude follows the skills and plugins that are installed on the server like your own words. Install only those that you trust.
- The server you connect to asks for the changes and commands. Connect only to a server that you trust.
