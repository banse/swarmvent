// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IIntakeRequests, SwarmventCalendar} from "../src/SwarmventCalendar.sol";

// Forge executes these transactions in memory against the instance at the selected block.
contract DeployedCalendarTest is Test {
    SwarmventCalendar private calendar;
    IERC20 private imd;
    uint256 private day;
    address private alice;
    address private bob;

    function setUp() public {
        address instance = vm.envAddress("SWARMVENT_FORK_ADDRESS");
        assertEq(block.chainid, vm.envUint("SWARMVENT_FORK_CHAIN"));
        assertEq(instance.codehash, vm.envBytes32("SWARMVENT_FORK_CODEHASH"));
        calendar = SwarmventCalendar(instance);
        imd = calendar.imd();
        assertEq(address(imd), vm.envAddress("SWARMVENT_FORK_IMD"));
        assertEq(address(calendar.intake()), vm.envAddress("SWARMVENT_FORK_INTAKE"));

        for (uint256 i = 1; i <= calendar.DOORS(); i++) {
            uint256 opens = calendar.START() + (i - 1) * calendar.DOOR_LENGTH();
            if (block.timestamp >= opens + calendar.DOOR_LENGTH() || calendar.doorInfo(i).wordCount != 0) continue;
            day = i;
            if (block.timestamp < opens) vm.warp(opens);
            break;
        }
        require(day != 0, "Select an earlier fork block with an untouched door in season");
        assertEq(calendar.today(), day);
        alice = makeAddr("swarmvent-fork-alice");
        bob = makeAddr("swarmvent-fork-bob");
        deal(address(imd), alice, 1 ether);
        deal(address(imd), bob, 1 ether);
    }

    function contribute(address payer, string memory word, uint256 amount) private returns (uint256 tokenId) {
        vm.startPrank(payer);
        assertTrue(imd.approve(address(calendar), amount));
        tokenId = calendar.elf(day, word, amount);
        vm.stopPrank();
        assertEq(calendar.ownerOf(tokenId), payer);
        assertEq(calendar.paidBy(day, payer), amount);
        assertEq(imd.allowance(payer, address(calendar)), 0);
    }

    function testContributorsMintAndOrderFromIntake() public {
        uint256 price = calendar.retryPrice();
        uint256 target = calendar.THRESHOLD();
        uint256 first = calendar.MIN_PAYMENT();
        require(price > 0 && price <= target, "Current Intake price cannot buy a door order");
        uint256 balanceBefore = imd.balanceOf(address(calendar));
        uint256 aliceId = contribute(alice, "lantern", first);
        uint256 bobId = contribute(bob, "snow", target - first);
        assertTrue(aliceId != bobId);
        SwarmventCalendar.Door memory door = calendar.doorInfo(day);
        assertEq(door.status, calendar.STATUS_ORDERED());
        assertEq(door.orders, 1);
        assertEq(door.raised, target);
        assertEq(door.words[0], "lantern");
        assertEq(door.words[1], "snow");
        assertTrue(door.requestId != bytes32(0));
        assertEq(calendar.doorOfRequest(door.requestId), day);
        (address payer, address callback, bytes4 selector, bool completed) =
            IIntakeRequests(address(calendar.intake())).requests(door.requestId);
        assertEq(payer, address(calendar));
        assertEq(callback, address(calendar));
        assertEq(selector, SwarmventCalendar.onResult.selector);
        assertFalse(completed);
        assertEq(imd.balanceOf(address(calendar)), balanceBefore + target - price);
    }

    function testUnfundedDoorRefundsIMDAndKeepsSouvenir() public {
        uint256 balanceBefore = imd.balanceOf(alice);
        uint256 payment = calendar.MIN_PAYMENT();
        uint256 tokenId = contribute(alice, "frost", payment);
        assertEq(imd.balanceOf(alice), balanceBefore - payment);
        vm.warp(calendar.START() + day * calendar.DOOR_LENGTH());
        vm.prank(alice);
        assertEq(calendar.reclaim(day), payment);
        assertEq(imd.balanceOf(alice), balanceBefore);
        assertEq(calendar.ownerOf(tokenId), alice);
        assertTrue(calendar.hasReclaimed(day, alice));
    }
}
