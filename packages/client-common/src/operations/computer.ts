import { Computer as Rpcs } from "@magnitudedev/sdk";
import { Group, QueryClient } from "@magnitudedev/effect-query";
import { mutation, query } from "./bind";

const GetComputerView = query(Rpcs.getComputerView, (client) => client.computer.getComputerView);
const InstallComputerView = mutation(Rpcs.installComputerView, (client) => client.computer.installComputerView, {
  synchronize: () => QueryClient.invalidate(GetComputerView.match({})),
});
const AllowComputerView = mutation(Rpcs.allowComputerView, (client) => client.computer.allowComputerView);

export const Computer = Group.make({ GetComputerView, InstallComputerView, AllowComputerView });
