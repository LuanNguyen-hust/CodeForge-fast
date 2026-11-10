from dataclasses import dataclass

@dataclass
class Order:
    order_id: str
    user_id: str
    amount: float
    status: str = "PENDING"
